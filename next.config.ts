import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Next.js streams metadata by default: title, description and canonical can
  // arrive after <head>, inside <body>. Google ignores a canonical there. Only
  // user agents matching this pattern get them in <head>, and the built-in list
  // does not include Googlebot. Match everyone, so all visitors get the same HTML.
  htmlLimitedBots: /.*/,
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "cf.geekdo-images.com",
      },
    ],
  },
};

export default nextConfig;
