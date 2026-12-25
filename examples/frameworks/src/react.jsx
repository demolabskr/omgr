import "omgr/omgr.css";
import { createContext, StrictMode, useContext, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { OmgrGrid } from "omgr/react";
import { base, columns, makeRows } from "./shared.js";

const Greeting = createContext("");

/** 바깥의 Context를 그대로 쓰는 셀 */
function Owner({ value, row, options }) {
  const greeting = useContext(Greeting);
  const [count, setCount] = useState(0);
  return <button type="button" className="owner" onClick={() => { setCount(count + 1); options.onHello(row.key); }}>{greeting}{value}{count > 0 ? ` ${count}` : ""}</button>;
}

function App() {
  const grid = useRef(null);
  const [rows, setRows] = useState(makeRows);
  const [greeting, setGreeting] = useState("@");
  const [picked, setPicked] = useState(0);
  const [hello, setHello] = useState([]);
  const [narrow, setNarrow] = useState(false);
  const [shown, setShown] = useState(true);
  const [renders, setRenders] = useState(0);
  return (
    <Greeting value={greeting}>
      <p id="picked">{picked}개 선택</p>
      <p id="hello">{hello.join()}</p>
      <button type="button" onClick={() => setRenders(renders + 1)}>다시 그리기 {renders}</button>
      <button type="button" onClick={() => setGreeting("안녕 ")}>인사 바꾸기</button>
      <button type="button" onClick={() => setRows(makeRows(5, 100))}>자료 바꾸기</button>
      <button type="button" onClick={() => setNarrow(!narrow)}>좁게</button>
      <button type="button" onClick={() => setShown(!shown)}>표 없애기</button>
      <button type="button" onClick={() => grid.current.setSort("hours", "desc")}>시간 순서</button>
      {/* 다시 그릴 때마다 열과 함수가 새로 만들어지지만 표는 다시 세우지 않는다. */}
      {shown && <OmgrGrid
        {...base} ref={grid} className="grid" rows={rows} density={narrow ? "compact" : "standard"}
        columns={columns.map((column) => (column.key === "owner" ? { ...column, cell: { component: Owner, onHello: (key) => setHello([...hello, `${key}/${renders}`]) } } : column))}
        onSelect={({ count }) => setPicked(count)}
        onReady={(element) => { window.grid = element; window.made = (window.made ?? 0) + 1; }}
      />}
    </Greeting>
  );
}

createRoot(document.querySelector("#app")).render(<StrictMode><App /></StrictMode>);
