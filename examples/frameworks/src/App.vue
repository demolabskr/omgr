<script setup>
import { computed, provide, ref } from "vue";
import { OmgrGrid } from "omgr/vue";
import Owner from "./Owner.vue";
import { base, columns, makeRows } from "./shared.js";

const grid = ref(null);
const rows = ref(makeRows());
const greeting = ref("@");
const picked = ref(0);
const hello = ref([]);
const narrow = ref(false);
const shown = ref(true);
const renders = ref(0);
provide("greeting", greeting);

const list = computed(() => columns.map((column) => (column.key === "owner"
  ? { ...column, cell: { component: Owner, onHello: (key) => hello.value.push(`${key}/${renders.value}`) } } : column)));

function ready(element) {
  window.grid = element;
  window.made = (window.made ?? 0) + 1;
}
</script>

<template>
  <p id="picked">{{ picked }}개 선택</p>
  <p id="hello">{{ hello.join() }}</p>
  <button type="button" @click="renders += 1">다시 그리기 {{ renders }}</button>
  <button type="button" @click="greeting = '안녕 '">인사 바꾸기</button>
  <button type="button" @click="rows = makeRows(5, 100)">자료 바꾸기</button>
  <button type="button" @click="rows[0].title = '제자리에서 고침'">제자리 고치기</button>
  <button type="button" @click="narrow = !narrow">좁게</button>
  <button type="button" @click="shown = !shown">표 없애기</button>
  <button type="button" @click="grid.setSort('hours', 'desc')">시간 순서</button>
  <OmgrGrid
    v-if="shown" ref="grid" class="grid" v-bind="base" :rows="rows" :columns="list" :density="narrow ? 'compact' : 'standard'"
    @select="picked = $event.count" @ready="ready"
  />
</template>
