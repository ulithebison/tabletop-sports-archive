import type { Metadata } from "next";

// The contact page is a client component and cannot export metadata itself.
export const metadata: Metadata = {
  alternates: { canonical: "/contact" },
  title: "Contact",
  description:
    "Get in touch with the Tabletop Sports Games Archive: questions, corrections, and suggestions.",
};

export default function ContactLayout({ children }: { children: React.ReactNode }) {
  return children;
}
