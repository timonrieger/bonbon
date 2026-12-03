import { buttonVariants } from '@/components/ui/button';

// Remove after the remaining pages and receipt controls use Button or buttonVariants.
export const buttonStyles = {
  primary: buttonVariants(),
  secondary: buttonVariants({ variant: 'outline' }),
  danger: buttonVariants({ variant: 'destructive' }),
  dangerOutline: buttonVariants({ variant: 'destructiveOutline' }),
  text: buttonVariants({ variant: 'link', size: 'text' }),
  dangerText: buttonVariants({ variant: 'destructiveLink', size: 'text' }),
  icon: buttonVariants({ variant: 'outline', size: 'icon' })
} as const;
