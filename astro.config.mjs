import { defineConfig } from 'astro/config';
import tailwindcss from '@tailwindcss/vite';
import sitemap from '@astrojs/sitemap';
import robotsTxt from 'astro-robots-txt';

const githubRepo = process.env.GITHUB_REPOSITORY; // e.g. "owner/repo"
const [repoOwner, repoName] = githubRepo ? githubRepo.split('/') : [];

const site =
  process.env.SITE_URL ||
  (repoOwner ? `https://${repoOwner}.github.io` : 'http://localhost:4321');

const base =
  process.env.BASE_PATH ||
  (repoName && repoName !== `${repoOwner}.github.io` ? `/${repoName}` : '/');

export default defineConfig({
  site,
  base,
  integrations: [
    sitemap({
      changefreq: 'weekly',
      priority: 0.7,
      lastmod: new Date(),
    }),
    robotsTxt(),
  ],
  vite: {
    plugins: [tailwindcss()],
  },
  markdown: {
    shikiConfig: {
      theme: 'github-dark',
    },
  },
});
