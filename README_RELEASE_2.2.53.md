# 画境 AI 画布 2.2.53

## 本版更新

- 修复 Photoshop 与画境连续传图失败：PNG 双向改为有序分块传输，单块不超过 256 KiB Base64，单图上限保持 50 MiB。
- 桥接层逐块检查传输顺序、总字节数、填充与 PNG 签名，不再把整张 Base64 图片拼回一个消息；导入失败后清理当前请求并允许继续传图。
- Photoshop 仅在图片完成导入、画布已创建图片节点后收到成功确认。

## 发布文件

- `Huajing-AI-Canvas-2.2.53-win-x64.exe`：Windows x64 NSIS 安装包。
- `Huajing-AI-Canvas-2.2.53-source-20261022.zip`：应用源码、测试、构建配置和设计资料；不含依赖目录、历史构建产物或用户数据。
- Photoshop 插件 1.0.20 安装包与源码见 `photoshop-layer-copy-plugin` 发布目录。

## 验证

- 画境自动化测试：364/364 通过。
- Photoshop 插件自动化测试：114/114 通过。
- 源码启动冒烟：15/15 通过，无控制台错误。
- 打包版启动冒烟：15/15 通过，无控制台错误。
- Windows x64 NSIS 安装包构建成功。
- 自动化测试未替代 Photoshop 实机连续收发验收；实际 CEP 面板回归需在用户的 Photoshop 中确认。
