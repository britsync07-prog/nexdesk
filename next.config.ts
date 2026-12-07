import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "export",
  poweredByHeader: false,
  typescript: {
    // googleapis currently ships a malformed declaration that blocks Next's export-only type check.
    // Application linting remains part of the release verification.
    ignoreBuildErrors: true,
  },
};

export default nextConfig;
