# Other people's work in this repository

The code is Apache 2.0 ([LICENSE](LICENSE)), except the files below. They keep the licence they came with, and each
folder has a `LICENSE` file that names them. The full texts are in [LICENSES](LICENSES/).

| Where | What | Licence | From |
|---|---|---|---|
| [`hardware/sm-t385/build/overlay/kernel`](hardware/sm-t385/build/overlay/LICENSE) | Kernel patches, configuration, recipe and device tree for the SM-T385 | GPL-2.0-only; `gta2slte_wcnss_pronto.dtsi` BSD-3-Clause | [akprof2000's SM-T385 port](https://github.com/akprof2000/samsung-t385-postmarketos), for the [msm89x7-mainline](https://github.com/msm89x7-mainline/linux) kernel; the tree from [sapphicdisaster's SM-T380 port](https://github.com/sapphicdisaster/t380-linux) |
| [`hardware/sm-t385/build/overlay/device`](hardware/sm-t385/build/overlay/LICENSE) | Device package: sound profile, services, settings | MIT | akprof2000's port |
| [`hardware/sm-t385/build/overlay/libcamera`](hardware/sm-t385/build/overlay/LICENSE) | Camera patches and sensor files | LGPL-2.1-or-later and GPL-2.0-or-later; most sensor files CC0-1.0 | [libcamera](https://libcamera.org), with patches by Robert Mader and Frederic Laing, and akprof2000's port |
| [`hardware/sm-t380/kernel-charge-guard`](hardware/sm-t380/kernel-charge-guard/LICENSE), [`hardware/sm-t385/kernel-charge-guard`](hardware/sm-t385/kernel-charge-guard/LICENSE) | The charging driver | GPL-2.0-only | Changed from the SM5703 driver in akprof2000's port; temperature table from Samsung's kernel source |
| [`hardware/sm-t380/board`](hardware/sm-t380/board/LICENSE) | Device trees for the SM-T380, and the board file for lk2nd | GPL-2.0-only; `gta2swifi_wcnss_pronto.dtsi` BSD-3-Clause | Changed from akprof2000's and sapphicdisaster's ports |
| [`hardware/sm-t385/fixes`](hardware/sm-t385/fixes/LICENSE), [`hardware/sm-t380/sound`](hardware/sm-t380/sound/LICENSE) | One patch to PipeWire, two to the sound profile | MIT | [PipeWire](https://pipewire.org), akprof2000's port |
| [`hardware/sm-t385/charging-policy`](hardware/sm-t385/charging-policy/LICENSE), [`hardware/sm-t385/qualification-tools/battery-thermistor`](hardware/sm-t385/qualification-tools/battery-thermistor/LICENSE) | The battery's temperature table (`stock-calibration.json`) | GPL-2.0 | Samsung's kernel source |
| [`gateway/home-assistant`](gateway/home-assistant/LICENSE) | Repairs to the GE Cync library: `cync_routing.py`, `cync_frame_buffer.py`, `cync_session_trace.py` | GPL-3.0-or-later | [pycync](https://github.com/Kinachi249/pycync) 0.6.1 by Kinachi249 |
| [`hardware/stands`](hardware/stands/README.md) | Two stands to print for the SM-T380, and the holder for their plug | CC BY-SA | Fitted from [a wall mount by pretenda](https://www.thingiverse.com/thing:6928933) |
| [`runtime/fonts`](runtime/fonts/PROVENANCE.md) | DM Sans, Josefin Slab, Space Mono | SIL Open Font License 1.1, in each font's folder | [Google Fonts](https://github.com/google/fonts) |

## Not in the repository, but fetched or built on by the guide

- The settings for the cameras' small picture, from akprof2000's port, who took them from Samsung's camera software: [the camera file](hardware/sm-t385/build/README.md#the-camera-file).
- The bootloader, [lk2nd](https://github.com/msm8916-mainline/lk2nd), ready-made from akprof2000's port.
- postmarketOS, called [Nura](https://nura.eco) since September 2026, on Alpine Linux, and Qt.
- Your own tablet's firmware, which is Samsung's and Qualcomm's. It comes from your tablet and can't be passed on.
- On the Pi: [Home Assistant](https://www.home-assistant.io).

An image or a bundle you build holds many of these. If you give one to somebody else, their licences apply to it, among them the GPL's rule that the
source goes with it.

## Pictures and names

The pictures on the panels and in the examples are drawn by the `generate*.py` scripts beside them. Names of services and products belong to their
owners and are only used to say what works with what. Nobody named here has endorsed this project.
