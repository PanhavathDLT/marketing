import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Bundle only the files needed to run into .next/standalone (small Docker image)
  output: "standalone",
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
