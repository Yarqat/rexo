import { redirect } from "next/navigation";

// The campaigns section opens on the list of campaigns.
export default function CampaignsIndex() {
  redirect("/campaigns/mailings");
}
