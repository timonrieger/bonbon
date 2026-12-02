import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 rounded-md text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground enabled-hover:bg-primary-hover',
        secondary: 'bg-secondary text-secondary-foreground enabled-hover:bg-accent',
        outline:
          'border border-input bg-background text-secondary-foreground enabled-hover:bg-secondary',
        destructive:
          'bg-destructive text-destructive-foreground enabled-hover:bg-destructive-hover',
        destructiveOutline:
          'border border-destructive bg-background text-destructive enabled-hover:bg-destructive-muted',
        link: 'text-secondary-foreground underline enabled-hover:text-foreground',
        destructiveLink: 'text-destructive underline enabled-hover:text-destructive-hover'
      },
      size: {
        default: 'min-h-9 px-4 py-2 font-medium',
        text: 'p-0',
        icon: 'size-9 shrink-0 p-0'
      }
    },
    defaultVariants: { variant: 'default', size: 'default' }
  }
);

type ButtonProps = ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  };

export function Button({ asChild = false, variant, size, type, className, ...props }: ButtonProps) {
  const Component = asChild ? Slot : 'button';
  return (
    <Component
      data-slot="button"
      type={type ?? (asChild ? undefined : 'button')}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  );
}
