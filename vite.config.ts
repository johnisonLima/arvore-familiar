import { defineConfig } from 'vite';
import { publicDataPlugin, testDataPlugin } from './scripts/public-data-plugin';

export default defineConfig({
  base: '/arvore-familiar/',
  plugins: [publicDataPlugin(), testDataPlugin()],
});
