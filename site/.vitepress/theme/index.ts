import DefaultTheme from 'vitepress/theme-without-fonts';
import type { Theme } from 'vitepress';
import Layout from './Layout.vue';
import SiteFooter from './SiteFooter.vue';
import InstallCommand from './InstallCommand.vue';
import BrowserTest from './BrowserTest.vue';
import ComponentPicture from './ComponentPicture.vue';
import ComponentPreview from './ComponentPreview.vue';
import RecorderDemo from './RecorderDemo.vue';
import RecordingTool from './RecordingTool.vue';
import VueRecorder from '../../demo/vue/VoiceRecorder.vue';
import './style.css';

export default {
  extends: DefaultTheme,
  Layout,
  async enhanceApp({ app }) {
    if (import.meta.env.SSR) app.provide('recorder', (await import('../../demo/static')).face);
    for (const [name, component] of Object.entries({ InstallCommand, SiteFooter, BrowserTest, ComponentPicture, ComponentPreview, RecorderDemo, RecordingTool, VueRecorder })) app.component(name, component);
  },
} satisfies Theme;
