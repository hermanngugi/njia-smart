import { createFileRoute, redirect } from "@tanstack/react-router";

// Payroll now lives inside HR & Employees.
export const Route = createFileRoute("/_authed/payroll")({
  beforeLoad: () => {
    throw redirect({ to: "/hr", search: { tab: "payroll" } });
  },
});
