# SM-T380 sound

Applies to the SM-T380 (gta2swifi) only.

`gta2swifi-sound-profile.patch` is against the SM-T385 sound profile **after** the microphone
capture-rate fix (`hardware/sm-t385/fixes/microphone-capture-rate.patch`), installed at
`/usr/share/alsa/ucm2/Samsung/gta2slte/HiFi.conf`. The card keeps the name `samsung-gta2slte`
on this model, so the path is the same.

| | SHA-256 |
|---|---|
| Input (SM-T385 profile, microphone fix applied) | `7b89ea69d9c64f69a84b439f8044a026c05d7acc61416f95328fe946f4f5b979` |
| Output (SM-T380 profile built from source) | `052677ac47c52c4ec341e5e69a073a6b7a0ccb650d68d3790cac3b650f333046` |

The source build uses the checked-in SM-T385 profile, which already includes the
capture-rate fix. Two comments changed after hardware testing. All audio settings
are identical to those tested on unit A. The separate prebuilt path still expects
the original `HiFi.conf.gta2swifi` file with SHA-256 `7be70d716c4675f58b3849840600d4ad26cefa4bc31e08bfdc37ee01283e9f7f`.

From the repository root, run `python3 -m unittest discover -s surfaces/hardware/sm-t380/sound`
to verify the patch and both source-build hashes without building an image.

## Audio routing

- Each playback stream has one fixed back end, set in the verb sequence before any stream is
  opened: MultiMedia1 to the primary bus (codec, headphones), MultiMedia3 to the quaternary
  bus (TFA9890 amplifier, loudspeaker). The Speaker device plays on `hw:N,2`.
- The codec outputs the SM-T385 profile used as "speaker" (earpiece, line out) are off.
- The only built-in microphone is the device the profile calls Mic2 (third analogue input),
  at 48 kHz, Samsung's analogue gain step 6 and 18 dB of digital gain. There is no Mic1.

It needs the Linux device tree with `qcom,sd-lines = <0>` on the quaternary playback port
(tree SHA-256 `eb40b64c7594b1b118c8949a689d1516b73a78565382ab1a87e644071d2f4469`).

`speaker-level.sh` runs once on a unit's first start (a one-time unit written by the image
script): it waits for the speaker to exist in the screen session's sound service, sets it to
half volume, reads it back and leaves a marker. The sound service remembers the level from
then on. This is what gives a unit its start level. The older `90-rupert-speaker-level.pa`
below is still installed but is read before the sound card exists, so it has no effect.

`90-rupert-speaker-level.pa` goes in `/etc/pulse/default.pa.d/`. It starts every sound-service
session with the loudspeaker at half volume. The amplifier runs without Samsung's speaker
protection under Linux and nothing limits the level yet; this is a starting level, not a limit.

Rollback on a unit: restore the previous profile file and remove the `.pa` file, restart the
sound service. The previous device tree is kept on unit A as
`/boot/msm8917-samsung-gta2swifi.before-sound.dtb`.
