import { createFileRoute, redirect } from "@tanstack/react-router";

// Petty cash & expenses now live inside Accounts.
export const Route = createFileRoute("/_authed/expenses")({
  beforeLoad: () => {
    throw redirect({ to: "/accounts" });
  },
});
