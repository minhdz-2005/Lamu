import { PublicOrganizationPage } from "@/features/organization-public/PublicOrganizationPage";

export default async function PublicOrganizationRoute({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  return <PublicOrganizationPage slug={slug} />;
}
