import { cache } from "react";
import { redirect } from "next/navigation";
import { createClient } from "./server";

/**
 * Admin guard. Call it first in every admin page, layout and server action,
 * before any data is loaded or changed. The layout alone is not enough: pages
 * render independently of it, and server actions are public POST endpoints.
 *
 * Redirects to /admin/login if the visitor is not signed in or not listed in
 * the `admins` table. The login page is outside the (authenticated) group and
 * never redirects on its own, so this can't loop.
 *
 * `cache` shares one check between the layout and the page of a request.
 */
export const requireAdmin = cache(async () => {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect("/admin/login");

  const { data: isAdmin, error } = await supabase.rpc("is_admin");

  // Deny access, but don't report "not an admin" when the check itself failed
  // (e.g. docs/supabase-admin-migration.sql has not been run yet).
  if (error) throw new Error(`Admin check failed: ${error.message}`);

  if (isAdmin !== true) redirect("/admin/login?error=not-admin");

  return { supabase, user };
});
