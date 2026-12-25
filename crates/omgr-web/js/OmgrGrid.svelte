<!-- Svelte 5 연결. 앱의 Svelte 도구가 앱과 같은 판으로 컴파일한다. -->
<script>
  import { onDestroy, untrack } from "svelte";
  import { Binding, CellStore, Properties } from "./binding.js";

  let { class: className = undefined, style = undefined, id = undefined, onReady = undefined, grid = $bindable(null), rows = undefined, ...rest } = $props();

  let holder;
  let binding = null;
  let failure = $state.raw(null);
  /** 셀 컴포넌트의 목록 */
  let cells = $state.raw([]);

  const store = new CellStore();
  const properties = new Properties(store);
  onDestroy(store.subscribe(() => { cells = store.read().map((entry) => ({ id: entry.id, element: entry.element, info: entry.info, ...entry.current() })); }));

  // `rows.push(…)`나 `rows[0].name = …`처럼 제자리에서 바꾼 것도 듣는다. 큰 자료는 `$state.raw`로 두면 배열을 바꿀 때만 본다.
  const plain = $derived(Array.isArray(rows) ? $state.snapshot(rows) : rows);
  const read = () => ({ ...properties.read(rest), rows: plain });

  $effect(() => {
    const made = new Binding(holder, untrack(read), {
      ready: (element) => {
        grid = element;
        onReady?.(element);
      },
      failed: (error) => {
        if (rest.onError) rest.onError({ name: "error", code: error?.code ?? "UNKNOWN", path: error?.path ?? null, requestId: null });
        else failure = { error };
      },
    });
    binding = made;
    return () => {
      binding = null;
      made.close();
      grid = null;
    };
  });

  $effect(() => { binding?.update(read()); });
  // 받는 곳이 없으면 `<svelte:boundary>`가 잡도록 던진다.
  $effect(() => { if (failure) throw failure.error; });

  /** 셀 안으로 옮긴다. 바깥의 context와 이어져 있다. */
  function into(node, place) {
    place.append(node);
    return { destroy: () => node.remove() };
  }
</script>

<div bind:this={holder} class={className} {style} {id}></div>
{#each cells as { id: key, element, info, component: Component, options } (key)}
  <div class="omgr-component" use:into={element}><Component {...info} {options} /></div>
{/each}
