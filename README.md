# HelioHelix 镜道几何试验台

厂内浏览器入口为 [镜道几何试验台](https://8.141.17.78/heliohelix/)，使用 MFOSOSS 工作台会话。车辆沿给定路段手动移位或按 4 m/s 连续移动，查看双前弓构型、传感器视锥、多层感知域及镜面进出记录。点击体素可读取深度、空间键、传感器和镜号。操作和导入文件都在浏览器内处理。

## 场景与范围

默认厂内镜道、车身尺寸、双前弓和传感器外参均为演示模板。德令哈中控 10 MW 二号场使用 SOSSIM DT V31 冻结路段和 50 m 走廊内的镜位。路段为规划连线，镜位源自影像判读，三维姿态沿用模板。真实镜位文件由部署方单独提供，受项目与场区权限保护。

可导入带 geometry 的冻结快照、原始 SOSSIM 场景 geometry 响应或 heliohelix.scene.v1 JSON。快照可附 heliohelix.roadId、siteId、vehicle、sensors、mirrorDefaults 和按资产 ID 的 mirrorOverrides。镜心坐标、车体尺寸和量程以米计，朝向和视场角以弧度计。车体坐标 x 向前、y 向左、z 向上。镜面 tilt 从水平面起算，azimuth 是法线的水平朝向。scene.mjs 中的 createDemo() 返回一份完整模板。

## 空间计算

OctoMap 1.10.0 的官方 OcTree 以 WebAssembly 存储 0.5 m 镜面占据。语义八叉树在同一坐标网格按体素和深度登记镜号及感知域。视锥与立方体逐层做几何相交检查。车辆附近和镜面细分至 0.5 m，其余感知域使用 1 m、2 m。多传感器重叠计同一活动叶上登记多个传感器的格数，镜面相交计同时登记传感器和镜面占据的格数。两项均为几何判定。实际可见性还需传感器遮挡和信号模型。

轻量镜心目录使用平面分桶。车体原点到镜心的水平距离小于等于 50 m 时，生成渲染几何并登记镜面占据；超过 50 m 当步移除渲染模型和注册。两个镜面共用的体素在最后一个离开后清除。页面的刷新耗时包含镜面加载卸载和场域注册，GPU 绘制独立运行。

## 云端验收及发布

将待测版本上传 ECS。在独立目录运行 node --test *.test.mjs，再运行 node benchmark.mjs 和 node benchmark.mjs delingha.json，按米核验沿途镜位并统计耗时。STAGE_DIR 指向候选目录时，browser-test.cjs 使用 ECS Chromium 检查完整界面和真实路段切换。浏览器工具目录由 BROWSER_TOOLS 指定，SCREENSHOT 可指定截图路径。本版本不写业务数据库。

部署脚本 deploy/publish.py 接受已验收的源码目录、冻结切片文件和 Git 提交号。发布到独立路径，重载 Nginx，沿用 MFOSOSS 登录及德令哈场区权限。release 中 web 与 private 分开存放。发布后通过生产 HTTPS 入口核对版本与访问控制。

vendor/octomap.wasm、three.js 和中文字体可离线加载。native/build-wasm.sh 使用 WASI SDK 25 和 OctoMap 1.10.0 的源码目录构建占据内核；对应许可证位于 vendor。
