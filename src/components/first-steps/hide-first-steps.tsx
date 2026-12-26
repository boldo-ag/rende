'use client';

/** "Hide": tira a lista do topo de `/jobs` neste navegador. Ela continua no menu do avatar ("Getting started"). */

import { useRouter } from 'next/navigation';

import { PillButton } from '@/components/ui/pill';
import { FIRST_STEPS_COOKIE } from '@/lib/people/first-steps-cookie';

export function HideFirstSteps() {
  const router = useRouter();
  return (
    <PillButton
      onClick={() => {
        document.cookie = `${FIRST_STEPS_COOKIE}=hidden; path=/; max-age=31536000; SameSite=Lax`;
        router.refresh();
      }}
      size="sm"
      title="You find it again in the menu of your account"
      tone="paperMuted"
      type="button"
    >
      Hide
    </PillButton>
  );
}
