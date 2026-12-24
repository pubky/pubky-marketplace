import { isStoreMode } from '@/config/store-mode';
import { CommerceAttestorGuideController } from '@/controllers/commerce/attestor-guide';
import { getMarketplaceNexusUrlIfConfigured, getNexusUrlIfConfigured } from '@/libs/runtime-config/runtime-config';
import { renderAgentGuide } from './agent-guide';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const indexUrl = getMarketplaceNexusUrlIfConfigured()?.replace(/\/+$/, '');
  const socialUrl = getNexusUrlIfConfigured()?.replace(/\/+$/, '');
  if (isStoreMode() || !indexUrl || !socialUrl) {
    return new Response('Not Found', {
      status: 404,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }
  const { trustedAttestors, ...profileStatus } = await CommerceAttestorGuideController.getTrustSnapshot();
  return new Response(renderAgentGuide(indexUrl, socialUrl, trustedAttestors, profileStatus), {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=0, must-revalidate',
    },
  });
}
