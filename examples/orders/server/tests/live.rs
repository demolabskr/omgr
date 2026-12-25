//! 실시간 연결의 서버 쪽. 실제 포트에 띄워 연결, 잠금과 접속자를 확인한다.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::net::SocketAddr;
use std::path::PathBuf;
use std::time::Duration;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{Request, header};
use futures_util::{SinkExt, StreamExt};
use omgr_example_orders::{AppState, app};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use tokio::task::JoinHandle;
use tokio::time::{sleep, timeout};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::{Error, Message};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async};
use tower::ServiceExt;

const WAIT: Duration = Duration::from_secs(3);
/// 오지 않아야 하는 것을 기다리는 시간.
const QUIET: Duration = Duration::from_millis(500);

/// HTTP 요청은 라우터에 바로 보내고 실시간 연결만 포트로 잇는다. 둘은 같은 상태를 쓴다.
struct Server {
    state: AppState,
    router: Router,
    address: SocketAddr,
    stop: Option<oneshot::Sender<()>>,
    done: JoinHandle<()>,
}

impl Server {
    async fn start() -> Self {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..");
        let state = AppState::new();
        let router = app(state.clone(), root);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let (stop, stopped) = oneshot::channel::<()>();
        let serving = axum::serve(listener, router.clone()).with_graceful_shutdown(async {
            let _ = stopped.await;
        });
        let done = tokio::spawn(async move { serving.await.unwrap() });
        Self {
            state,
            router,
            address,
            stop: Some(stop),
            done,
        }
    }

    /// 열린 연결이 있어도 서버가 끝나야 한다.
    async fn stop(mut self) {
        self.state.close_live();
        self.stop.take().unwrap().send(()).unwrap();
        timeout(WAIT, self.done).await.unwrap().unwrap();
    }

    async fn post(&self, user: &str, path: &str, body: Value) -> (u16, Value) {
        let request = Request::builder()
            .method("POST")
            .uri(path)
            .header(header::HOST, "127.0.0.1")
            .header(header::CONTENT_TYPE, "application/json")
            .header("x-demo-user", user)
            .body(Body::from(body.to_string()))
            .unwrap();
        let response = self.router.clone().oneshot(request).await.unwrap();
        let status = response.status().as_u16();
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    async fn demo(&self, body: Value) {
        let (status, value) = self.post("kim", "/api/demo", body).await;
        assert_eq!(status, 200, "{value}");
    }

    async fn edit(&self, body: Value) {
        let (status, value) = self.post("kim", "/api/demo/edit", body).await;
        assert_eq!(status, 200, "{value}");
    }

    async fn acquire(&self, user: &str, session: &str, targets: Value) -> (u16, Value) {
        let body = json!({ "requestId": 1, "session": session, "targets": targets });
        self.post(user, "/api/locks/acquire", body).await
    }

    async fn save(&self, user: &str, id: &str, session: &str, change: Value) -> Value {
        let mut body = json!({ "requestId": id, "changes": [change] });
        if !session.is_empty() {
            body["session"] = session.into();
        }
        let (status, value) = self.post(user, "/api/orders/save", body).await;
        assert_eq!(status, 200, "{value}");
        value["results"][0].clone()
    }

    fn url(&self, user: &str, session: &str, from: Option<u64>) -> String {
        let from = from.map(|at| format!("&from={at}")).unwrap_or_default();
        format!(
            "ws://{}/api/live/socket?user={user}&session={session}{from}",
            self.address
        )
    }

    async fn socket(&self, user: &str, session: &str, from: Option<u64>) -> Socket {
        let (socket, _) = connect_async(self.url(user, session, from)).await.unwrap();
        Socket(socket)
    }

    async fn refused(&self, user: &str) -> u16 {
        match connect_async(self.url(user, "s", None)).await {
            Err(Error::Http(response)) => response.status().as_u16(),
            other => panic!("{other:?}"),
        }
    }

    async fn events(&self, user: &str, session: &str, from: Option<u64>) -> Events {
        let from = from.map(|at| format!("&from={at}")).unwrap_or_default();
        let mut stream = TcpStream::connect(self.address).await.unwrap();
        let request = format!(
            "GET /api/live/events?user={user}&session={session}{from} HTTP/1.1\r\nHost: {}\r\n\r\n",
            self.address
        );
        stream.write_all(request.as_bytes()).await.unwrap();
        Events(BufReader::new(stream))
    }
}

struct Socket(WebSocketStream<MaybeTlsStream<TcpStream>>);

impl Socket {
    /// 다음 메시지. 끊겼으면 `None`이다.
    async fn receive(&mut self) -> Option<Value> {
        loop {
            match timeout(WAIT, self.0.next()).await.expect("메시지가 없다") {
                Some(Ok(Message::Text(text))) => return Some(serde_json::from_str(&text).unwrap()),
                Some(Ok(Message::Close(_)) | Err(_)) | None => return None,
                Some(Ok(_)) => {}
            }
        }
    }

    /// `name`이 든 다음 메시지.
    async fn next(&mut self, name: &str) -> Value {
        loop {
            let message = self.receive().await.expect("끊겼다");
            if message.get(name).is_some() {
                return message;
            }
        }
    }

    /// 접속자 수가 `count`가 될 때까지 읽는다.
    async fn people(&mut self, count: u64) -> Value {
        loop {
            let message = self.next("presence").await;
            if message["presence"]["count"] == count {
                return message["presence"].clone();
            }
        }
    }

    async fn send(&mut self, value: Value) {
        self.0.send(Message::text(value.to_string())).await.unwrap();
    }

    async fn quiet(&mut self) {
        let received = timeout(QUIET, self.0.next()).await;
        assert!(received.is_err(), "{received:?}");
    }
}

struct Events(BufReader<TcpStream>);

impl Events {
    async fn next(&mut self, name: &str) -> Value {
        loop {
            let mut line = String::new();
            let read = timeout(WAIT, self.0.read_line(&mut line)).await;
            assert!(read.expect("메시지가 없다").unwrap() > 0, "끊겼다");
            assert!(!line.starts_with("event:"), "{line}");
            if let Some(data) = line.strip_prefix("data: ") {
                let message: Value = serde_json::from_str(data).unwrap();
                if message.get(name).is_some() {
                    return message;
                }
            }
        }
    }
}

fn memo(key: &str, text: &str) -> Value {
    json!({ "key": key, "values": { "memo": text } })
}

fn changed(key: &str, version: u64, values: Value) -> Value {
    json!({ "key": key, "kind": "changed", "version": version, "values": values, "before": {} })
}

fn target(key: Option<&str>, column: Option<&str>, name: Option<&str>) -> Value {
    json!({ "key": key, "column": column, "name": name })
}

#[tokio::test]
async fn 끊긴_뒤의_변경을_이어_받고_이어_줄_수_없으면_다시_조회하게_한다() {
    let server = Server::start().await;
    let mut socket = server.socket("kim", "a", None).await;
    assert_eq!(socket.receive().await.unwrap(), json!({ "position": 0 }));
    assert_eq!(socket.receive().await.unwrap(), json!({ "locks": [] }));
    assert_eq!(
        socket.receive().await.unwrap(),
        json!({ "presence": { "count": 1, "people": [] } })
    );
    server.edit(memo("ord-0001", "하나")).await;
    let first = socket.next("changes").await;
    assert_eq!(
        (&first["position"], &first["after"]),
        (&json!(1), &json!(0))
    );
    assert!(first["id"].is_string());
    let change = &first["changes"][0];
    assert_eq!(
        (&change["type"], &change["key"], &change["values"]),
        (
            &json!("update"),
            &json!("ord-0001"),
            &json!({ "memo": "하나" })
        )
    );
    assert_eq!(change["version"], 2);
    drop(socket);

    // 저장으로 바꾼 것과 지운 것도 이력에 남는다.
    let saved = server
        .save(
            "kim",
            "1",
            "",
            changed("ord-0002", 1, json!({ "memo": "둘" })),
        )
        .await;
    assert_eq!(saved["status"], "saved");
    server
        .edit(json!({ "key": "ord-0003", "remove": true }))
        .await;
    let mut socket = server.socket("kim", "a", Some(1)).await;
    let second = socket.receive().await.unwrap();
    assert_eq!(
        (&second["after"], &second["position"]),
        (&json!(1), &json!(2))
    );
    assert_eq!(second["changes"][0]["by"], "김하늘");
    assert_eq!(second["changes"][0]["values"], json!({ "memo": "둘" }));
    let third = socket.receive().await.unwrap();
    assert_eq!(third["changes"][0]["type"], "remove");
    assert_eq!(third["position"], 3);
    socket.next("presence").await;

    // 빠진 것이 없으면 위치만 알린다.
    let mut current = server.socket("kim", "b", Some(3)).await;
    assert_eq!(current.receive().await.unwrap(), json!({ "position": 3 }));

    server.demo(json!({ "forgetLive": true })).await;
    for from in [1, 99] {
        let mut late = server.socket("kim", "c", Some(from)).await;
        assert_eq!(
            late.receive().await.unwrap(),
            json!({ "reset": true, "position": 3 })
        );
    }
    // 행을 알 수 없는 변경은 다시 조회하게 한다.
    server.demo(json!({ "swap": true })).await;
    assert_eq!(
        current.next("reset").await,
        json!({ "reset": true, "position": 4 })
    );
    server.demo(json!({ "reset": true })).await;
    current.next("access").await;
    assert_eq!(current.next("reset").await["position"], 5);
    server.stop().await;
}

#[tokio::test]
async fn 받는_사람의_지금_권한으로_거른다() {
    let server = Server::start().await;
    let mut park = server.socket("park", "p", None).await;
    let mut lee = server.socket("lee", "l", None).await;
    assert_eq!(park.people(2).await, json!({ "count": 2 }));
    lee.people(2).await;
    server
        .demo(json!({ "permissions": { "user": "lee", "masked": ["contact"] } }))
        .await;
    assert_eq!(lee.next("access").await, json!({ "access": true }));
    server
        .edit(json!({ "key": "ord-0001", "values": { "contact": "010-9999-8888" } }))
        .await;
    assert_eq!(
        park.next("changes").await["changes"][0]["values"],
        json!({})
    );
    assert_eq!(
        lee.next("changes").await["changes"][0]["values"],
        json!({ "contact": "010-****-8888" })
    );

    server
        .demo(json!({ "permissions": { "user": "lee", "read": false } }))
        .await;
    lee.next("access").await;
    server.edit(memo("ord-0001", "비밀")).await;
    let message = lee.next("changes").await;
    assert_eq!(
        (&message["changes"], &message["position"], &message["after"]),
        (&json!([]), &json!(2), &json!(1))
    );
    assert_eq!(server.refused("none").await, 403);
    assert_eq!(server.refused("nobody").await, 401);

    // 다른 사이트의 페이지는 열 수 없다.
    let mut request = server.url("kim", "x", None).into_client_request().unwrap();
    let origin = "http://example.test".parse().unwrap();
    request.headers_mut().insert("origin", origin);
    assert!(matches!(
        connect_async(request).await,
        Err(Error::Http(response)) if response.status() == 403
    ));
    server.stop().await;
}

#[tokio::test]
async fn 접속자의_위치는_볼_수_있는_것만_보내고_끊으면_뺀다() {
    let server = Server::start().await;
    let mut kim = server.socket("kim", "secret-kim", None).await;
    let mut park = server.socket("park", "p", None).await;
    let mut lee = server.socket("lee", "l", None).await;
    lee.people(3).await;
    park.people(3).await;
    // 모르는 모양은 무시한다.
    kim.send(json!({ "presence": { "cell": null, "extra": 1 } }))
        .await;
    kim.send(json!({ "presence": {
        "cell": { "key": "ord-0001", "column": "contact" }, "editing": true,
        "range": { "rows": ["ord-0001"], "columns": ["contact", "memo"] } } }))
        .await;
    let seen = |presence: &Value| {
        presence["people"]
            .as_array()
            .unwrap()
            .iter()
            .find(|person| person["name"] == "김하늘")
            .unwrap()
            .clone()
    };
    let person = loop {
        let person = seen(&lee.next("presence").await["presence"]);
        if person["editing"] == true {
            break person;
        }
    };
    assert_eq!(
        person["cell"],
        json!({ "key": "ord-0001", "column": "contact" })
    );
    assert!(!person["id"].as_str().unwrap().contains("secret"));
    // park는 수만 받으므로 다시 받을 것이 없다.
    park.quiet().await;

    server
        .demo(json!({ "permissions": { "user": "lee", "hidden": ["contact"] } }))
        .await;
    let person = seen(&lee.next("presence").await["presence"]);
    assert_eq!(
        (&person["cell"], &person["editing"]),
        (&Value::Null, &json!(false))
    );
    assert_eq!(person["range"]["columns"], json!(["memo"]));

    drop(kim);
    let left = lee.people(2).await;
    assert_eq!(left["people"].as_array().unwrap().len(), 1);
    assert_eq!(park.people(2).await, json!({ "count": 2 }));
    server.stop().await;
}

#[tokio::test]
async fn 셀_행_전체와_앱이_정한_범위가_겹치는_것만_거절한다() {
    let server = Server::start().await;
    let cell = |column| target(Some("ord-0001"), Some(column), None);
    let row = target(Some("ord-0001"), None, None);
    let all = target(None, None, None);
    let (_, held) = server.acquire("kim", "a", json!([cell("memo")])).await;
    assert_eq!(held["refused"], json!([]));
    let lock = &held["locks"][0];
    assert_eq!(
        (&lock["key"], &lock["column"]),
        (&json!("ord-0001"), &json!("memo"))
    );
    assert!(lock["ttl"].as_u64().unwrap() > 29_000);
    let (_, again) = server.acquire("kim", "a", json!([cell("memo")])).await;
    // 앞의 청을 놓는 요청이 늦게 와도 새 잠금은 남는다.
    assert_ne!(again["locks"][0]["id"], lock["id"]);

    let (_, other) = server.acquire("lee", "b", json!([cell("quantity")])).await;
    assert_eq!(other["locks"].as_array().unwrap().len(), 1);
    // 같은 사용자라도 세션이 다르면 다른 사람이다.
    for (user, session, wanted) in [
        ("kim", "c", cell("memo")),
        ("lee", "b", cell("memo")),
        ("lee", "b", row.clone()),
        ("lee", "b", all.clone()),
    ] {
        let (_, value) = server.acquire(user, session, json!([wanted])).await;
        assert_eq!(value["locks"], json!([]), "{value}");
        assert_eq!(value["refused"][0]["target"], wanted);
        assert!(value["refused"][0]["by"]["name"].is_string());
    }
    // 앞의 네 행 가운데 상태가 같은 행을 잠근다.
    let (_, named) = server
        .acquire("lee", "d", json!([target(None, None, Some("status:완료"))]))
        .await;
    assert_eq!(named["refused"], json!([]), "{named}");
    let keys = named["locks"][0]["keys"].as_array().unwrap();
    assert!(
        keys.len() > 100 && !keys.contains(&json!("ord-0001")),
        "{}",
        keys.len()
    );
    let inside = target(keys[0].as_str(), Some("memo"), None);
    let (_, value) = server.acquire("kim", "c", json!([inside])).await;
    assert_eq!(value["locks"], json!([]), "{value}");

    for (targets, code) in [
        (json!([target(None, None, Some("team:1"))]), "QUERY_INVALID"),
        (json!([target(None, Some("memo"), None)]), "QUERY_INVALID"),
        (
            json!([target(Some("ord-9999"), None, None)]),
            "ACCESS_DENIED",
        ),
        (json!([cell("nope")]), "ACCESS_DENIED"),
    ] {
        let (_, value) = server.acquire("kim", "a", targets).await;
        assert_eq!(value["code"], code);
    }
    for user in ["park", "choi"] {
        let (status, value) = server.acquire(user, "p", json!([cell("contact")])).await;
        assert_eq!((status, &value["code"]), (403, &json!("ACCESS_DENIED")));
    }

    // 자기 것은 목록에서 빠지고 볼 수 없는 열의 잠금도 빠진다.
    let mut kim = server.socket("kim", "a", None).await;
    let locks = kim.next("locks").await["locks"].clone();
    assert_eq!(locks.as_array().unwrap().len(), 2, "{locks}");
    server
        .demo(json!({ "permissions": { "user": "kim", "hidden": ["quantity"] } }))
        .await;
    let locks = kim.next("locks").await["locks"].clone();
    assert_eq!(locks.as_array().unwrap().len(), 1, "{locks}");
    assert_eq!(locks[0]["by"]["name"], "이바다");

    let id = again["locks"][0]["id"].clone();
    let body = json!({ "requestId": 2, "session": "a", "ids": [id, "모르는 것"] });
    let (_, renewed) = server.post("kim", "/api/locks/renew", body.clone()).await;
    assert_eq!(renewed["locks"].as_array().unwrap().len(), 1);
    server.post("kim", "/api/locks/release", body.clone()).await;
    let (_, renewed) = server.post("kim", "/api/locks/renew", body).await;
    assert_eq!(renewed["locks"], json!([]));
    server.stop().await;
}

#[tokio::test]
async fn 잠긴_행은_저장하지_못하고_만료_뒤에는_판으로_판정한다() {
    let server = Server::start().await;
    server.demo(json!({ "lockSeconds": 0.3 })).await;
    let row = json!([target(Some("ord-0001"), None, None)]);
    let (_, held) = server.acquire("kim", "a", row.clone()).await;
    let mut watcher = server.socket("lee", "w", None).await;
    assert_eq!(watcher.next("locks").await["locks"][0]["key"], "ord-0001");

    let edit = changed("ord-0001", 1, json!({ "memo": "남" }));
    let locked = json!({ "key": "ord-0001", "status": "failed", "code": "LOCKED" });
    for (user, session, id) in [("lee", "b", "1"), ("kim", "", "2"), ("kim", "z", "3")] {
        assert_eq!(server.save(user, id, session, edit.clone()).await, locked);
    }
    let removal = json!({ "key": "ord-0001", "kind": "deleted", "version": 1, "before": {} });
    assert_eq!(server.save("kim", "4", "b", removal).await, locked);
    // 만료는 1초 안에 알려진다.
    let expired = timeout(Duration::from_secs(1), watcher.next("locks")).await;
    assert_eq!(expired.unwrap(), json!({ "locks": [] }));

    server.acquire("lee", "b", row).await;
    let saved = server.save("lee", "5", "b", edit).await;
    assert_eq!(saved["status"], "saved");
    sleep(Duration::from_millis(350)).await;
    let mut late = json!({ "requestId": "6", "session": "a", "locks": [held["locks"][0]["id"]] });
    late["changes"] = json!([changed("ord-0001", 1, json!({ "memo": "늦은 값" }))]);
    let (_, value) = server.post("kim", "/api/orders/save", late.clone()).await;
    assert_eq!(value["results"][0]["status"], "conflict", "{value}");
    // 세션과 잠금은 다시 보낸 요청의 판정에 넣지 않는다.
    late["session"] = "other".into();
    assert_eq!(server.post("kim", "/api/orders/save", late).await.1, value);

    // 셀 잠금은 같은 행의 다른 열을 막지 않는다.
    server.demo(json!({ "lockSeconds": 30 })).await;
    let cell = json!([target(Some("ord-0002"), Some("memo"), None)]);
    server.acquire("kim", "a", cell).await;
    let other = changed("ord-0002", 1, json!({ "quantity": 4 }));
    assert_eq!(server.save("lee", "7", "b", other).await["status"], "saved");
    let same = changed("ord-0002", 2, json!({ "memo": "x" }));
    assert_eq!(
        server.save("lee", "8", "b", same.clone()).await["code"],
        "LOCKED"
    );
    assert_eq!(server.save("kim", "9", "a", same).await["status"], "saved");
    server.stop().await;
}

#[tokio::test]
async fn sse와_websocket은_같은_변경을_받는다() {
    let server = Server::start().await;
    let mut events = server.events("kim", "e", None).await;
    assert_eq!(events.next("position").await, json!({ "position": 0 }));
    let mut socket = server.socket("kim", "w", None).await;
    socket.people(2).await;
    server.edit(memo("ord-0001", "같은 값")).await;
    let first = socket.next("changes").await;
    assert_eq!(events.next("changes").await, first);
    let mut resumed = server.events("kim", "r", Some(0)).await;
    assert_eq!(resumed.next("changes").await, first);

    let body = json!({ "requestId": 1, "session": "e",
        "presence": { "cell": { "key": "ord-0002", "column": "memo" }, "editing": true } });
    assert_eq!(server.post("kim", "/api/live/presence", body).await.0, 200);
    let seen = loop {
        let presence = socket.next("presence").await;
        let people = presence["presence"]["people"].as_array().unwrap().clone();
        if let Some(person) = people.into_iter().find(|person| person["editing"] == true) {
            break person;
        }
    };
    assert_eq!(seen["cell"]["key"], "ord-0002");
    let unknown = json!({ "requestId": 2, "session": "e", "presence": { "what": 1 } });
    let (status, value) = server.post("kim", "/api/live/presence", unknown).await;
    assert_eq!((status, &value["code"]), (400, &json!("QUERY_INVALID")));

    drop(events);
    drop(resumed);
    socket.people(1).await;
    server.stop().await;
}

#[tokio::test]
async fn 연결을_모두_끊고_새_연결을_거절한다() {
    let server = Server::start().await;
    let mut socket = server.socket("kim", "a", None).await;
    let mut events = server.events("kim", "e", None).await;
    events.next("position").await;
    socket.people(2).await;
    server
        .demo(json!({ "dropLive": true, "liveDown": true }))
        .await;
    while socket.receive().await.is_some() {}
    let mut rest = String::new();
    while timeout(WAIT, events.0.read_line(&mut rest))
        .await
        .unwrap()
        .unwrap()
        > 0
    {
        // 덩어리 전송의 끝이 오면 응답이 끝난 것이다.
        if rest.ends_with("0\r\n\r\n") {
            break;
        }
    }
    assert_eq!(server.refused("kim").await, 503);
    server.demo(json!({ "liveDown": false })).await;
    let mut socket = server.socket("kim", "a", Some(0)).await;
    assert_eq!(socket.people(1).await["people"], json!([]));
    // 끊지 않고 둔 연결이 있어도 서버가 끝난다.
    let _events = server.events("lee", "l", None).await;
    server.stop().await;
}

#[tokio::test]
async fn 이력에서_밀린_연결은_다시_조회하게_한다() {
    let server = Server::start().await;
    let mut socket = server.socket("kim", "a", None).await;
    socket.people(1).await;
    // 한 저장은 양보 없이 반영되므로 연결은 그사이의 변경을 읽지 못한다.
    let changes: Vec<Value> = (1..=501)
        .map(|at| changed(&format!("ord-{at:04}"), 1, json!({ "memo": "많이" })))
        .collect();
    let body = json!({ "requestId": "many", "changes": changes });
    let (status, _) = server.post("kim", "/api/orders/save", body).await;
    assert_eq!(status, 200);
    assert_eq!(
        socket.next("position").await,
        json!({ "reset": true, "position": 501 })
    );
    server.stop().await;
}
