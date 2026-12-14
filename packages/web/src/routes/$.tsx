import { createFileRoute } from "@tanstack/react-router";

import { Home } from "./index.tsx";

export const Route = createFileRoute("/$")({
  component: Home,
});
