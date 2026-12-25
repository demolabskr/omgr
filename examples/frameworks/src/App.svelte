<script>
  import { setContext } from "svelte";
  import { OmgrGrid } from "omgr/svelte";
  import Owner from "./Owner.svelte";
  import { base, columns, makeRows } from "./shared.js";

  let grid = $state(null);
  let rows = $state(makeRows());
  const greeting = $state({ text: "@" });
  let picked = $state(0);
  let hello = $state([]);
  let narrow = $state(false);
  let shown = $state(true);
  let renders = $state(0);
  setContext("greeting", greeting);

  const list = $derived(columns.map((column) => (column.key === "owner" ? { ...column, cell: { component: Owner, onHello: (key) => hello.push(`${key}/${renders}`) } } : column)));

  function ready(element) {
    window.grid = element;
    window.made = (window.made ?? 0) + 1;
  }
</script>

<p id="picked">{picked}개 선택</p>
<p id="hello">{hello.join()}</p>
<button type="button" onclick={() => (renders += 1)}>다시 그리기 {renders}</button>
<button type="button" onclick={() => (greeting.text = "안녕 ")}>인사 바꾸기</button>
<button type="button" onclick={() => (rows = makeRows(5, 100))}>자료 바꾸기</button>
<button type="button" onclick={() => (rows[0].title = "제자리에서 고침")}>제자리 고치기</button>
<button type="button" onclick={() => (narrow = !narrow)}>좁게</button>
<button type="button" onclick={() => (shown = !shown)}>표 없애기</button>
<button type="button" onclick={() => grid.setSort("hours", "desc")}>시간 순서</button>
{#if shown}
  <OmgrGrid bind:grid class="grid" {...base} {rows} columns={list} density={narrow ? "compact" : "standard"} onSelect={({ count }) => (picked = count)} onReady={ready} />
{/if}
