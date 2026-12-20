# What the slicer worker image carries

The image is an aggregate of separate programs. Each keeps its own licence. The table says, for each, where the image carries its licence and source, or where it names them.

| Program                                                                      | Licence                                                                        | Source in the image                                                                                                        |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| The worker: `worker.ts`, `engine.ts`, `contract.ts`, `fixtures.ts` in `/app` | AGPL-3.0-only, as all of STL Quest                                             | The files themselves, which Node runs as they are                                                                          |
| OrcaSlicer 2.5.4, in `/opt/orca`, and its presets, in `/opt/orca-profiles`   | AGPL-3.0, `/usr/share/slicer-worker/licenses/OrcaSlicer.LICENSE.txt`           | `/usr/share/slicer-worker/source/OrcaSlicer-2.5.4.tar.gz`                                                                  |
| Node.js 24, `/usr/local/bin/node`                                            | MIT and the notices it lists, `/usr/share/slicer-worker/licenses/node.LICENSE` | The official `node:24-bookworm-slim` image, by the digest in the `Dockerfile`                                              |
| Ubuntu 24.04 and the libraries the engine needs                              | Each package's own, in `/usr/share/doc/<package>/copyright`                    | Each package's source package, listed with its version in `/usr/share/slicer-worker/packages.tsv`, from the Ubuntu archive |

## OrcaSlicer

The engine is upstream's Linux AppImage of release v2.5.4 for the image's architecture, unpacked, with one change: its embedded Python standard library is removed, so its pipeline plugins cannot start. Nothing else is rebuilt or patched. The source archive is upstream's archive of tag v2.5.4, and it holds the build scripts for the AppImage and the libraries it bundles. `/usr/share/slicer-worker/source/SHA256SUMS` lists the checksum of the AppImage the image was built from and of the source archive, and the `Dockerfile` refuses to build with any other.

The engine's optional printer network plugin is downloaded separately and is not part of the engine's licence; the image does not carry it, and the worker never talks to a printer.
