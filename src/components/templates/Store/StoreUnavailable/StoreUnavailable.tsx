import { Typography } from '@/atoms/Typography/Typography';
import { STORE_UNAVAILABLE_MESSAGE, STORE_UNAVAILABLE_TITLE } from '@/libs/store-claim/store-unavailable-document';

export function StoreUnavailable() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-3 px-6 text-center">
      <Typography as="h1" size="lg" className="text-3xl font-bold">
        {STORE_UNAVAILABLE_TITLE}
      </Typography>
      <Typography as="p" className="text-muted-foreground">
        {STORE_UNAVAILABLE_MESSAGE}
      </Typography>
    </main>
  );
}
