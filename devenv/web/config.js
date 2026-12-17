// Deployment settings, read by app/main.js. Edit this file on your host
// (no rebuild needed).
window.FMD_CONFIG = {
  // The unkernel distro image (relative to this page, or an absolute URL
  // whose server allows CORS and range requests).
  image: "images/fmd.erofs",
  // Memory for the Linux machine, in MiB. The browser reserves all of it when
  // the page opens. A build needs well under 100; raise this if a program in the
  // terminal runs out.
  memoryMiB: 256,
  // The most CPUs Linux may use (fewer on computers with fewer cores). SDCC compiles
  // one file at a time, so more than 2 gains little.
  cpus: 2,
  // Let the Extensions view install web extensions from open-vsx.org.
  openVsx: true,
};
