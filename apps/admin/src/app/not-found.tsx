import { AuthCard, AuthFrame } from "@/components/auth-frame";
import { LinkButton } from "@/components/ui";

export default function NotFound() {
  return (
    <AuthFrame title="Page not found">
      <AuthCard>
        <h1 className="heading text-2xl">This page does not exist</h1>
        <p className="prose-body mt-2 text-[0.95rem] text-muted">
          The address may be mistyped, or the item it pointed to may have been deleted.
        </p>
        <div className="mt-6">
          <LinkButton href="/">Go to the overview</LinkButton>
        </div>
      </AuthCard>
    </AuthFrame>
  );
}
