import type { Metadata } from "next";
import type { ReactNode } from "react";
import "@fontsource-variable/dm-sans";
import "./workspace.css";
import "./chat.css";
import "./sources.css";
import "@xyflow/react/dist/style.css";
import "./studio.css";
import { WorkspaceProvider } from "@web/workspace/provider";

export const metadata: Metadata = { title: "Notebook Studio" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <WorkspaceProvider>{children}</WorkspaceProvider>
      </body>
    </html>
  );
}
