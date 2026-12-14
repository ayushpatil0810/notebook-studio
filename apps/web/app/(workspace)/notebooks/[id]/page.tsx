import { NotebookWorkspace } from "@web/workspace/notebook-workspace";
import { notFound } from "next/navigation";
import { z } from "zod";

export default async function NotebookPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const parsed = z.uuid().safeParse((await params).id);
  if (!parsed.success) notFound();
  return <NotebookWorkspace key={parsed.data} id={parsed.data.toLowerCase()} />;
}
