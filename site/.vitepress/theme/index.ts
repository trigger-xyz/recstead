import DefaultTheme from 'vitepress/theme-without-fonts';
import type { Theme } from 'vitepress';
import { h } from 'vue';
import RecorderDemo from './RecorderDemo.vue';
import './style.css';

export default {
  extends: DefaultTheme,
  Layout: () => h(DefaultTheme.Layout, null, { 'home-hero-image': () => h(RecorderDemo) }),
  enhanceApp({ app }) { app.component('RecorderDemo', RecorderDemo); },
} satisfies Theme;
