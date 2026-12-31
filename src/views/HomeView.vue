<script lang="ts" setup>
// @ts-nocheck

import DashbordMenu from "@/components/dashbord-menu.vue";
</script>

<template>
  <div class="home-root">
    <dashbord-menu class="home-menu" />
    <!-- Wrapper scroll unique : sauve toutes les vues d'un coup.
      Les .acc-page / .page-scroll gardent leur scroll interne sans conflit
      (hauteur viewport absolue, indépendante du parent). -->
    <div class="home-view-scroll">
      <router-view />
    </div>
  </div>
</template>

<style scoped>

.el-scrollbar{
  background-color: #f5f5f5;
}

.el-space{
  width: 100%;
}

.home-root {
  display: flex;
  flex-direction: column;
  height: 100vh;
  min-height: 0;
  width: 100%;
  overflow: hidden;
  background: var(--app-page-bg-color, #f5f5f5);
}

/* Menu : jamais écrasé, hauteur naturelle (~60px), popups + tag année visibles. */
.home-menu {
  flex: 0 0 auto;
  flex-shrink: 0;
}

/* Zone scroll : flex:1 donne la hauteur réelle, height:calc = fallback robuste
   si le contexte flex est cassé (height:100% seul = 0 quand parent auto). */
.home-view-scroll {
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
  width: 100%;
  height: calc(100vh - 60px);
  overflow-y: auto;
  overflow-x: auto;
  box-sizing: border-box;
  background: var(--app-page-bg-color, #f5f5f5);
}

@supports (height: 100dvh) {
  .home-root {
    height: 100dvh;
  }
  .home-view-scroll {
    height: calc(100dvh - 60px);
  }
}

</style>