import { Toaster as SonnerToaster, type ToasterProps } from 'sonner';
import { useTheme } from '@/app/theme-provider';

export function Toaster(props: ToasterProps) {
  const { theme } = useTheme();
  return (
    <SonnerToaster
      theme={theme}
      position="bottom-right"
      closeButton
      toastOptions={{
        style: {
          background: 'var(--popover)',
          border: '1px solid var(--border)',
          color: 'var(--popover-foreground)',
        },
      }}
      {...props}
    />
  );
}
