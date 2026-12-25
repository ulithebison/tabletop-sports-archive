import { requireAdmin } from "@/lib/supabase/require-admin";
import { AdminNav } from "../AdminNav";

export const metadata = {
  title: {
    default: "Admin",
    template: "%s | Admin — Tabletop Sports Games Archive",
  },
};

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { user } = await requireAdmin();

  return (
    <div
      className="min-h-screen flex flex-col"
      style={{ background: "var(--color-bg-base)" }}
    >
      <AdminNav userEmail={user.email ?? null} />
      <main className="flex-1">{children}</main>
    </div>
  );
}
