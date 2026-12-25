import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/constants";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      // /submit/review/: one noindex form per game (~6,800), wastes crawl budget
      disallow: ["/admin", "/api", "/submit/review/"],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
