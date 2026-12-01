import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * Merges conditional class names with Tailwind CSS conflict resolution.
 *
 * @param inputs - Class values, arrays, or conditional class records.
 * @returns Deduplicated Tailwind-safe class string.
 * @example
 * cn('px-3 py-2', isActive && 'bg-primary text-primary-foreground')
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
