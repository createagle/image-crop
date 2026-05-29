import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Turbopack handles wasm imports natively, so an empty object is enough
  // to silence the "webpack config without turbopack config" warning.
  output: "export",
  turbopack: {},

  // Webpack fallback for `next dev --webpack` and production `next build`
  // (Next 16 still uses webpack for `next build` unless --turbopack is passed).
  webpack: (config) => {
    config.experiments = {
      ...config.experiments,
      asyncWebAssembly: true,
      layers: true,
    };
    return config;
  },
};

export default nextConfig;
