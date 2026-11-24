# MODNet 试衣间人物前景

API 和 Worker 使用本目录的 FP32 ONNX 文件在本机 CPU 上得到人物透明度。原图和原视频独立保存在私有存储。输入、蒙版及帧图集在本地处理。

| 条目 | 值 |
| --- | --- |
| 上游 | Zhanghan Ke 等，MODNet，AAAI 2022。[原项目](https://github.com/ZHKKKe/MODNet) |
| ONNX 文件 | `Xenova/modnet`，修订 `fa2fa546052fba4c08921230a26cc69a333fca12`。[固定版本](https://huggingface.co/Xenova/modnet/blob/fa2fa546052fba4c08921230a26cc69a333fca12/onnx/model.onnx) |
| 本地文件 | `portrait.onnx`，25,888,640 字节。文件内容与上游全精度文件一致。 |
| SHA-256 | `07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9` |
| 许可 | Apache License 2.0，见同目录 [LICENSE](LICENSE)。 |

试衣间的奶油白针织、灰色西裤样片用于全精度与量化版对比。全精度保留了本样片的衣身和裤腿。修改权重、预处理或透明度算法后，同步更新私有前景缓存版本，重新生成默认模特的展示图，并用明暗衣料复核正面和转身帧。
