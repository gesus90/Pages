import { cn } from "@/app/lib/cn";

interface DashboardIconProps {
  readonly className?: string;
}

function IconFrame({
  children,
  className,
}: DashboardIconProps & {
  readonly children: React.ReactNode;
}): React.ReactElement {
  return (
    <svg
      className={cn("size-5", className)}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

/** Folder icon used for the project rows. */
export function DashboardFolderIcon({
  className,
}: DashboardIconProps): React.ReactElement {
  return (
    <IconFrame className={className}>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </IconFrame>
  );
}

/** Right arrow used for panel header links. */
export function DashboardArrowRightIcon({
  className,
}: DashboardIconProps): React.ReactElement {
  return (
    <IconFrame className={className}>
      <path d="M5 12h14" />
      <path d="m13 6 6 6-6 6" />
    </IconFrame>
  );
}
