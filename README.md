# GitShelf

一个文件管理网页：批量上传 PDF、EPUB、Word 和 Markdown，自动转成 Markdown，再批量下载。没有服务器，网页放在 GitHub Pages，文件存在你自己的私有仓库。

## 能做什么

- 一次拖入多个文件或整个文件夹，显示每个文件的进度，大文件自动分片
- 下载纯文字 `.md`，或带图片的 `.zip`；多选时打包成一个压缩包
- 文件夹、搜索、排序、重命名、移动、删除
- 转换失败可以重试，排队中的可以取消
- 同步到 Obsidian 仓库

单个 PDF 最大 500 MB，其他格式最大 100 MB。

## 由哪几部分组成

| 位置 | 内容 |
| :--- | :--- |
| 本仓库 `src/` | 网页（Preact + Vite） |
| 本仓库 `scripts/` | 转换脚本（Python，调用 MinerU） |
| 本仓库 `storage/` | 私有存储仓库的初始文件 |
| 私有仓库 `gitshelf-files` | 文件清单、转换结果、排队任务、转换工作流 |

上传的原件先放在临时分支 `upload/*`，转换完就删除，不会进入主分支的历史。

## 第一次安装

1. 新建私有仓库 `gitshelf-files`，把 `storage/` 里的内容（含 `.github`）推到 `main` 分支。
2. 在这个私有仓库的 Settings → Secrets and variables → Actions 里添加 `MINERU_TOKEN`。
3. 本仓库的 Settings → Pages 选择 GitHub Actions 部署。
4. 打开网页，按登录页的说明创建令牌并登录。

## 开发

```bash
npm install
npm run dev     # 本地网页
npm test        # 网页测试
python -m unittest discover -s tests/scripts   # 转换脚本测试
```

基于 [Praeviso/GitShelf](https://github.com/Praeviso/GitShelf) 改造，MIT 许可。
