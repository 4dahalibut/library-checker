import { defineConfig } from "vite";
import { resolve } from "path";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  base: "/workout/",
  server: {
    port: 5558,
    proxy: {
      "/workout/api": "http://localhost:3456",
    },
    open: "/workout/workout.html",
  },
  appType: "mpa",
  plugins: [
    VitePWA({
      // The app's files live on the phone so it opens with no or slow signal (data is
      // kept by the app itself, and changes wait in its save queue). A new version
      // installs in the background; the app reloads onto it from the home screen,
      // never mid-workout (see main.ts).
      registerType: "autoUpdate",
      injectRegister: false,
      workbox: {
        globPatterns: ["**/*.{js,css,html,png,svg,ico,webmanifest}"],
        // Only this app's icons, not the other apps' that share the public folder
        globIgnores: ["**/icons/!(workout-*)"],
        navigateFallback: "/workout/workout.html",
        navigateFallbackAllowlist: [/^\/workout\/?$/, /^\/workout\/workout\.html$/],
        navigateFallbackDenylist: [/^\/workout\/api\//],
        skipWaiting: true,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.origin === "https://fonts.googleapis.com",
            handler: "StaleWhileRevalidate",
            options: { cacheName: "google-fonts-css" },
          },
          {
            urlPattern: ({ url }) => url.origin === "https://fonts.gstatic.com",
            handler: "CacheFirst",
            options: {
              cacheName: "google-fonts",
              expiration: { maxEntries: 20, maxAgeSeconds: 365 * 24 * 60 * 60 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
      manifest: {
        name: "Workouts",
        short_name: "Workouts",
        description: "Workout sequences with a checklist for each day",
        theme_color: "#ebe6ff",
        background_color: "#ebe6ff",
        display: "standalone",
        start_url: "/workout/",
        scope: "/workout/",
        icons: [
          {
            src: "/workout/icons/workout-192.png",
            sizes: "192x192",
            type: "image/png",
          },
          {
            src: "/workout/icons/workout-512.png",
            sizes: "512x512",
            type: "image/png",
          },
          {
            src: "/workout/icons/workout-maskable.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
    }),
  ],
  build: {
    outDir: "dist/workout-client",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: resolve(__dirname, "workout.html"),
      },
    },
  },
});
