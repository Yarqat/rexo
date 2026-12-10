import { Button, Container } from "@/components/ui";

export default function NotFound() {
  return (
    <section className="bg-bg p-2 sm:p-3">
      <div className="field flex min-h-[80svh] items-center rounded-[1.75rem] text-center sm:rounded-[2.5rem]">
        <Container className="flex flex-col items-center">
          <p className="label text-sm text-brand-text">Error 404</p>
          <h1 className="display mt-5 text-[clamp(2.8rem,8vw,6rem)]">
            This page was <span className="hl">not delivered.</span>
          </h1>
          <p className="prose-body mt-5 max-w-[44ch] text-lg text-muted">
            The address may be mistyped, or the page has moved. The home page has everything.
          </p>
          <div className="mt-9 flex flex-wrap justify-center gap-3">
            <Button href="/">Go to the home page</Button>
            <Button href="/features" variant="ghost">
              Browse features
            </Button>
          </div>
        </Container>
      </div>
    </section>
  );
}
