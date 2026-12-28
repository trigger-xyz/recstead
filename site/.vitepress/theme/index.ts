import DefaultTheme from 'vitepress/theme-without-fonts';
import type { Theme } from 'vitepress';
import { h } from 'vue';
import ComponentPicture from './ComponentPicture.vue';
import ComponentPreview from './ComponentPreview.vue';
import RecorderDemo from './RecorderDemo.vue';
import './style.css';

export default {
  extends: DefaultTheme,
  Layout: () => h(DefaultTheme.Layout, null, { 'home-hero-image': () => h(RecorderDemo) }),
  enhanceApp({ app }) {
    for (const [name, component] of Object.entries({ ComponentPicture, ComponentPreview, RecorderDemo })) app.component(name, component);
  },
} satisfies Theme;
