<script setup>
import { inject, ref } from "vue";

const props = defineProps(["value", "row", "column", "options"]);
const greeting = inject("greeting");
const count = ref(0);
function hello() {
  count.value += 1;
  props.options.onHello(props.row.key);
}
</script>

<template>
  <button type="button" class="owner" @click="hello">{{ greeting }}{{ value }}{{ count > 0 ? ` ${count}` : "" }}</button>
</template>
