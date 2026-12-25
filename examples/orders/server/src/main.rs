//! 가상 주문 예제 서버 실행부. 인자를 해석하고 127.0.0.1에서만 연다.

use std::io::Write;
use std::net::{Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::process::ExitCode;

use omgr_example_orders::{AppState, app};
use tokio::net::TcpListener;

const USAGE: &str = "사용법: omgr-example-orders [--port 4173] [--root <저장소>]";

struct Args {
    port: u16,
    root: PathBuf,
}

fn parse_args(mut args: impl Iterator<Item = String>) -> Result<Args, String> {
    let mut parsed = Args {
        port: 4173,
        root: PathBuf::from("."),
    };
    while let Some(name) = args.next() {
        let mut value = || args.next().ok_or(format!("{name} 값이 없습니다. {USAGE}"));
        match name.as_str() {
            "--port" => {
                parsed.port = value()?
                    .parse()
                    .map_err(|_| format!("--port는 0~65535입니다. {USAGE}"))?;
            }
            "--root" => parsed.root = PathBuf::from(value()?),
            _ => return Err(format!("알 수 없는 인자입니다. {USAGE}")),
        }
    }
    Ok(parsed)
}

async fn run(args: Args) -> std::io::Result<()> {
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, args.port));
    let listener = TcpListener::bind(address).await?;
    let mut stdout = std::io::stdout();
    writeln!(stdout, "http://{}", listener.local_addr()?)?;
    stdout.flush()?;
    let state = AppState::new();
    state.number_live_from_now();
    axum::serve(listener, app(state.clone(), args.root))
        .with_graceful_shutdown(async move {
            // 신호를 받을 수 없으면 종료 요청으로 보지 않고 계속 실행한다.
            if tokio::signal::ctrl_c().await.is_err() {
                std::future::pending::<()>().await;
            }
            // 열린 실시간 연결이 종료를 막지 않게 먼저 끊는다.
            state.close_live();
        })
        .await
}

#[tokio::main]
async fn main() -> ExitCode {
    let result = match parse_args(std::env::args().skip(1)) {
        Ok(args) => run(args).await.map_err(|error| error.to_string()),
        Err(message) => Err(message),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}
