<script>
  import { getContext } from "svelte";

  let { value, row, options } = $props();
  const greeting = getContext("greeting");
  let count = $state(0);
  function hello() {
    count += 1;
    options.onHello(row.key);
  }
</script>

<button type="button" class="owner" onclick={hello}>{greeting.text}{value}{count > 0 ? ` ${count}` : ""}</button>
