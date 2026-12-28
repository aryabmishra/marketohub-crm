import Image from "next/image";
import { cn } from "@/lib/utils";

interface MarketoHubLogoProps {
  className?: string;
  size?: "sm" | "md" | "lg";
}

const SIZE_CLASSES = {
  sm: "h-7 px-2 py-1",
  md: "h-9 px-2.5 py-1",
  lg: "h-12 px-3.5 py-1.5",
} as const;

const IMG_DIMS = {
  sm: { width: 124, height: 26 },
  md: { width: 154, height: 32 },
  lg: { width: 210, height: 44 },
} as const;

export function MarketoHubLogo({ className, size = "md" }: MarketoHubLogoProps) {
  const dims = IMG_DIMS[size];
  return (
    <div
      className={cn(
        "inline-flex items-center justify-center rounded-lg bg-white/95 shadow-xs ring-1 ring-black/5",
        SIZE_CLASSES[size],
        className
      )}
    >
      <Image
        src="/brand/marketohub-logo.png"
        alt="MarketoHub"
        width={dims.width}
        height={dims.height}
        className="h-full w-auto object-contain"
        priority
      />
    </div>
  );
}
