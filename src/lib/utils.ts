import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** Marks every search param as optional, so links don't have to pass `search`. */
export function optionalSearch<T extends object>(search: T): Partial<T> {
  return search;
}
