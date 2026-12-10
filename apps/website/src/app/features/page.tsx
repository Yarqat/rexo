import { AzIndex } from "@/components/az-index";
import { JsonLd } from "@/components/json-ld";
import { ClosingCta } from "@/components/sections";
import { Container, PageHero } from "@/components/ui";
import { az, featureCount } from "@/lib/content";
import { breadcrumb, pageMeta } from "@/lib/seo";
import { site } from "@/lib/site";

export const metadata = pageMeta({
  title: "Features A to Z: everything in a self-hosted email server",
  description: `All ${featureCount} Rexo.email features in one alphabetical list: aliases, backups, calendar, DKIM, DMARC reports, migration, multi-tenant admin, webmail and more, each marked with the release it ships in.`,
  path: "/features",
});

export default function FeaturesPage() {
  return (
    <>
      <PageHero
        eyebrow="Features"
        title="Everything, A to Z."
        lede={`${featureCount} features, in alphabetical order, each marked with the release it is planned for. Nothing here is hidden behind a paid tier, because there are no tiers.`}
      />

      <section className="py-14 sm:py-20" aria-label="Feature index">
        <Container>
          <AzIndex />
        </Container>
      </section>

      <ClosingCta />

      <JsonLd data={breadcrumb("Features", "/features")} />
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "ItemList",
          name: `${site.name} features`,
          numberOfItems: featureCount,
          itemListElement: az
            .flatMap((g) => g.items)
            .map((f, i) => ({ "@type": "ListItem", position: i + 1, name: f.name, description: f.body })),
        }}
      />
    </>
  );
}
