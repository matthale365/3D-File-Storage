// Edit these to make the site yours. Everything else updates automatically
// when you add model folders.
export const SITE = {
  // Name shown at the top of every page and in the browser tab.
  title: 'Parts Library',

  // One or two sentences under the title on the home page.
  intro: 'CAD files for printing and remixing. Open any part to spin it around, measure it, and download the STEP or Bambu Studio project.',

  // Optional: link shown in the footer (your GitHub repo, shop, etc.). Leave '' to hide.
  footerLink: { label: 'Source on GitHub', url: '' },

  // Files larger than this (in MB) wait for a click before loading the 3D
  // preview, so phones don't download huge files by accident.
  autoPreviewLimitMB: 40,

  // The GitHub repository the "Add a part" page saves to, as 'owner/repo'.
  // Leave '' to work it out from the site's github.io address.
  repo: '',

  // Currency sign for print costs (from the filament prices in Bambu Studio).
  currency: '$',

  // Show the "Add a part" button at the top of the page. Visitors who click it only
  // see a page asking for an access key, so it's safe to leave on.
  // (You can always reach it at your-site-address/#/add.)
  showManageLink: true,
};
