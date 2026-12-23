# Hand movement training

These scripts make `src/stage/motion/pose.json`, the small network that gives the hands their natural pose. You need them only to train it again.

The data is [FürElise](https://for-elise.github.io) (CC BY-NC 4.0). The full archive is 47 GB. `extract.py` reads single recordings over the network and keeps only the joints and the MIDI, about 360 MB for 40 pieces.

```sh
cd train
pip install numpy scipy torch
pip install --target lib mido
python extract.py 8      # read up to 8 GB of recordings
python build.py          # place them on the keyboard, make set.npz
python train.py 60 40    # 60 seconds, 40 channels
```

Delete `data/`, `lib/` and `set.npz` when you have finished. The weights are for non-commercial use only.
