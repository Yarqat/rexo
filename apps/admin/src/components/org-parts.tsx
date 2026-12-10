import { Ban, CircleCheck } from "lucide-react";
import { Badge } from "./ui";

export function OrganizationStatus({ suspended }: { suspended: boolean }) {
  return suspended ? (
    <Badge tone="danger" icon={Ban}>
      Suspended
    </Badge>
  ) : (
    <Badge tone="pass" icon={CircleCheck}>
      Active
    </Badge>
  );
}
