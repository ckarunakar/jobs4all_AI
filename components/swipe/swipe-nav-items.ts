import {
  GalleryHorizontalEnd,
  LayoutDashboard,
  LogIn,
  Settings,
  SquareKanban,
  UserRound,
  type LucideIcon,
} from "lucide-react";

export interface SwipeNavItem {
  label: string;
  href: string;
  icon: LucideIcon;
}

const SWIPE_ITEM: SwipeNavItem = { label: "Swipe", href: "/swipe", icon: GalleryHorizontalEnd };

export const SWIPE_NAV_ITEMS: SwipeNavItem[] = [
  SWIPE_ITEM,
  { label: "Dashboard", href: "/dashboard", icon: LayoutDashboard },
  { label: "Applications", href: "/applications", icon: SquareKanban },
  { label: "Profile", href: "/profile", icon: UserRound },
  { label: "Settings", href: "/settings", icon: Settings },
];

/** Guests only get the swipe deck and a way to log in; the other tabs need an account. */
export const GUEST_NAV_ITEMS: SwipeNavItem[] = [
  SWIPE_ITEM,
  { label: "Log in", href: "/login", icon: LogIn },
];
