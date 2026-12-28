import DefaultTheme from 'vitepress/theme-without-fonts';
import type { Theme } from 'vitepress';
import { h } from 'vue';
import BrowserTest from './BrowserTest.vue';
import ComponentPicture from './ComponentPicture.vue';
import ComponentPreview from './ComponentPreview.vue';
import RecorderDemo from './RecorderDemo.vue';
import RecordingTool from './RecordingTool.vue';
import VueRecorder from '../../demo/vue/VoiceRecorder.vue';
import './style.css';

export default {
  extends: DefaultTheme,
  Layout: () => h(DefaultTheme.Layout, null, { 'home-hero-image': () => h(RecorderDemo) }),
  enhanceApp({ app }) {
    for (const [name, component] of Object.entries({ BrowserTest, ComponentPicture, ComponentPreview, RecorderDemo, RecordingTool, VueRecorder })) app.component(name, component);
  },
} satisfies Theme;
