import { useTranslations } from 'next-intl';
import { ProgressSteps } from '@/molecules/ProgressSteps/ProgressSteps';

const CHECKOUT_STEPS = ['Cart', 'Checkout', 'Payment'] as const;

export function MarketplaceCheckoutSteps({
  currentStep,
  completed = false,
}: {
  currentStep: 1 | 2 | 3;
  completed?: boolean;
}) {
  const ui = useTranslations('MarketplaceCheckoutSteps');
  return (
    <div
      role="group"
      aria-label={
        completed
          ? ui('checkoutComplete')
          : ui('checkoutProgressStepCurrentstepOf3Value2', {
              currentStep: String(currentStep),
              value2: String(CHECKOUT_STEPS[currentStep - 1]),
            })
      }
      className="w-full md:w-[200px] lg:w-[320px] xl:w-[416px]"
    >
      <ProgressSteps
        currentStep={completed ? CHECKOUT_STEPS.length + 1 : currentStep}
        totalSteps={CHECKOUT_STEPS.length}
        className="static mt-0 max-w-none flex-none"
      />
    </div>
  );
}
