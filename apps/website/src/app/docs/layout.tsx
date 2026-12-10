import { DocsNav } from "@/components/docs-nav";
import { Container } from "@/components/ui";

export default function DocsLayout({ children }: LayoutProps<"/docs">) {
  return (
    <div className="pb-24 pt-28 sm:pt-36">
      <Container className="grid gap-8 lg:grid-cols-[220px_1fr] lg:gap-16">
        <DocsNav />
        {children}
      </Container>
    </div>
  );
}
