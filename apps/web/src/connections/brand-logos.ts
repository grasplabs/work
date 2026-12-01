import { filledMark } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";

// Other companies' own marks, and Grasp's: a brand is drawn as the brand
// draws itself, filled and in its own colours, never as a line redraw, so
// these are the product's and not Damsko's (its icons are Hugeicons only).
// Each is a list of filled parts on Damsko's 24 grid, with the transform
// that places the brand's own grid in it; a part in `currentColor` follows
// the ink. Vendored from Simple Icons (CC0, simpleicons.org) and the
// brands' published colours, 16 November 2026.

interface Part {
  d: string;
  fill: string;
}

/** A brand's parts as drawing data, placed on the 24 grid. */
const brandMark = (transform: string, parts: Part[]): IconData =>
  filledMark(
    parts.map(
      (part, index) =>
        [
          "path",
          { key: `part-${index}`, d: part.d, fill: part.fill, transform },
        ] as const
    )
  );

// Source: Grasp's own mark (public/brand/grasp-mark-ink.svg), its four
// parts as one path on its 29.2 by 24.7 grid, centred; follows the ink.
/** Grasp, our own mark. */
export const GraspLogo: IconData = brandMark(
  "translate(0 1.85) scale(0.8219)",
  [
    {
      d: "M5.73655 0L4.92188 4.55021H26.6572L27.4668 0H5.73655ZM15.1424 6.70117H2.0083L1.19531 11.2497H14.3277L15.1424 6.70117ZM13.9454 13.4023H0.812992L0 17.9509H13.1324L13.9454 13.4023ZM17.5191 6.70117L15.5077 17.9794H20.1365L21.3366 11.2497H23.6982L22.1193 20.1056H2.148L1.33838 24.6524H25.9352L29.1383 6.70117H17.5191Z",
      fill: "currentColor",
    },
  ]
);

/** Google. */
export const GoogleLogo: IconData = brandMark(
  "translate(0.96 0.96) scale(0.46)",
  [
    {
      d: "M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z",
      fill: "#EA4335",
    },
    {
      d: "M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z",
      fill: "#4285F4",
    },
    {
      d: "M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z",
      fill: "#FBBC05",
    },
    {
      d: "M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z",
      fill: "#34A853",
    },
  ]
);

/** Microsoft. */
export const MicrosoftLogo: IconData = brandMark(
  "translate(1.92 1.92) scale(0.84)",
  [
    { d: "M0 0h11.408v11.408H0z", fill: "#F25022" },
    { d: "M12.594 0H24v11.408H12.594z", fill: "#7FBA00" },
    { d: "M0 12.594h11.408V24H0z", fill: "#00A4EF" },
    { d: "M12.594 12.594H24V24H12.594z", fill: "#FFB900" },
  ]
);

// Source: Simple Icons (CC0), HubSpot's sprocket in its own orange, as
// #2503's library drew it.
/** HubSpot. */
export const HubSpotLogo: IconData = brandMark(
  "translate(0.96 0.96) scale(0.92)",
  [
    {
      d: "M18.164 7.93V5.084a2.198 2.198 0 001.267-1.978v-.067A2.2 2.2 0 0017.238.845h-.067a2.2 2.2 0 00-2.193 2.193v.067a2.196 2.196 0 001.252 1.973l.013.006v2.852a6.22 6.22 0 00-2.969 1.31l.012-.01-7.828-6.095A2.497 2.497 0 104.3 4.656l-.012.006 7.697 5.991a6.176 6.176 0 00-1.038 3.446c0 1.343.425 2.588 1.147 3.607l-.013-.02-2.342 2.343a1.968 1.968 0 00-.58-.095h-.002a2.033 2.033 0 102.033 2.033 1.978 1.978 0 00-.1-.595l.005.014 2.317-2.317a6.247 6.247 0 104.782-11.134l-.036-.005zm-.964 9.378a3.206 3.206 0 113.215-3.207v.002a3.206 3.206 0 01-3.207 3.207z",
      fill: "#FF7A59",
    },
  ]
);

// Source: Simple Icons (CC0), Shopify's bag in its own green.
/** Shopify. */
export const ShopifyLogo: IconData = brandMark(
  "translate(1.2 1.2) scale(0.9)",
  [
    {
      d: "M15.337 23.979l7.216-1.561s-2.604-17.613-2.625-17.73c-.018-.116-.114-.192-.211-.192s-1.929-.136-1.929-.136-1.275-1.274-1.439-1.411c-.045-.037-.075-.057-.121-.074l-.914 21.104h.023zM11.71 11.305s-.81-.424-1.774-.424c-1.447 0-1.504.906-1.504 1.141 0 1.232 3.24 1.715 3.24 4.629 0 2.295-1.44 3.76-3.406 3.76-2.354 0-3.54-1.465-3.54-1.465l.646-2.086s1.245 1.066 2.28 1.066c.675 0 .975-.545.975-.932 0-1.619-2.654-1.694-2.654-4.359-.034-2.237 1.571-4.416 4.827-4.416 1.257 0 1.875.361 1.875.361l-.945 2.715-.02.01zM11.17.83c.136 0 .271.038.405.135-.984.465-2.064 1.639-2.508 3.992-.656.213-1.293.405-1.889.578C7.697 3.75 8.951.84 11.17.84V.83zm1.235 2.949v.135c-.754.232-1.583.484-2.394.736.466-1.777 1.333-2.645 2.085-2.971.193.501.309 1.176.309 2.1zm.539-2.234c.694.074 1.141.867 1.429 1.755-.349.114-.735.231-1.158.366v-.252c0-.752-.096-1.371-.271-1.871v.002zm2.992 1.289c-.02 0-.06.021-.078.021s-.289.075-.714.21c-.423-1.233-1.176-2.37-2.508-2.37h-.115C12.135.209 11.669 0 11.265 0 8.159 0 6.675 3.877 6.21 5.846c-1.194.365-2.063.636-2.16.674-.675.213-.694.232-.772.87-.075.462-1.83 14.063-1.83 14.063L15.009 24l.927-21.166z",
      fill: "#7AB55C",
    },
  ]
);

// Source: Simple Icons (CC0), Trustpilot's star in its own green.
/** Trustpilot. */
export const TrustpilotLogo: IconData = brandMark(
  "translate(1.2 1.2) scale(0.9)",
  [
    {
      d: "M17.227 16.67l2.19 6.742-7.413-5.388 5.223-1.354zM24 9.31h-9.165L12.005.589l-2.84 8.723L0 9.3l7.422 5.397-2.84 8.714 7.422-5.388 4.583-3.326L24 9.311z",
      fill: "#00B67A",
    },
  ]
);

// Source: Iconify's logos set (CC0), google-gmail-2020, flat colours.
/** Gmail. */
export const GmailLogo: IconData = brandMark(
  "translate(1 3.71) scale(0.0859375)",
  [
    {
      d: "M58.182 192.05V93.14L27.507 65.077L0 49.504v125.091c0 9.658 7.825 17.455 17.455 17.455z",
      fill: "#4285f4",
    },
    {
      d: "M197.818 192.05h40.727c9.659 0 17.455-7.826 17.455-17.455V49.505l-31.156 17.837l-27.026 25.798z",
      fill: "#34a853",
    },
    {
      d: "m58.182 93.14l-4.174-38.647l4.174-36.989L128 69.868l69.818-52.364l4.669 34.992l-4.669 40.644L128 145.504z",
      fill: "#ea4335",
    },
    {
      d: "M197.818 17.504V93.14L256 49.504V26.231c0-21.585-24.64-33.89-41.89-20.945z",
      fill: "#fbbc04",
    },
    {
      d: "m0 49.504l26.759 20.07L58.182 93.14V17.504L41.89 5.286C24.61-7.66 0 4.646 0 26.23z",
      fill: "#c5221f",
    },
  ]
);
