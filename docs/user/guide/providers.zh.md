# 配置模型

[English](providers.md) | 中文

本指南假定你已按照[根 README](../../../README.zh.md#run)启动 Web UI。模型变更会在下一次请求时生效，不需要重启服务器。

## 配置 DeepSeek

在侧栏打开**供应商**，选择 **DeepSeek API**，在 **API 密钥**中输入密钥并保存。

![供应商页：已配置的供应商，上方是添加入口](providers-page.zh.png)

密钥是只写的。保存后，页面只会收到脱敏描述符，永远不会收到明文密钥。密钥存储在 `$DSH_HOME/.credentials.yaml` 中，settings 只保留它的凭据引用。

保存了密钥且使用默认端点时，DeepSeek 的模型跟随 DeepSeek API 发布的列表。第一次需要模型时加载列表，使用期间约每十分钟在后台刷新一次，无法加载时退回内置模型。编辑**模型**一节会改用你自己的列表，不再跟随发布的列表；点**恢复默认**会重新跟随并重新加载。使用发布的列表时，页面上显示的是内置模型，因此新发布的模型只出现在模型选择器中。列表、兜底和门控规则见 [API key 提供方参考](../../../packages/llm/llm-deepseek-api-key/README.zh.md)。

## 添加第三方供应商

在供应商页点击**添加**，选择一个供应商，也可以按名称或 id 搜索，例如 `anthropic`、`openai`、Kimi 对应的 `moonshotai`、GLM 对应的 `zai`。输入其 API 密钥，再点击**添加**。已安装目录会提供端点、协议和模型列表。

认证 **?** 说明已保存凭据的优先级和环境后备。密钥留空时，使用已保存凭据，或尝试读取列出的环境变量。绿色提示标明已检测到环境变量。黄色提示表示未检测到凭据变量；请输入 API 密钥或配置列出的变量。状态未确认表示读取失败。检测不验证凭据，也不测试连接。AWS profile 和 Google 应用默认凭据等供应商管理的凭据文件不在检查范围内。没有原生密钥认证的供应商（例如 `openai-codex`）不显示密钥字段，除非 profile 显式指定了凭据引用。

已保存的密钥显示为只读文字：脱敏预览，后面是**更换 API 密钥**和**清除 API 密钥**两个图标按钮。预览保留第一个连字符或下划线之前的标识，以及密钥的前五、后四个字符，但中间必须至少隐藏八个字符；否则整串和标识全部显示为点。计数使用 Unicode 码点。已保存的密钥本身不能显示、复制或局部编辑。要替换它，点**更换 API 密钥**，键入或粘贴完整的新密钥，再点**保存**。焦点离开该字段或按 Enter 时，通过校验的草稿恢复为只读文字，全部显示为点；再点**更换 API 密钥**可继续修改。格式有误的草稿连同报错留在输入框中。清空草稿会保留已保存的密钥。要移除存储覆盖并使用环境认证，点**清除 API 密钥**，再点**保存**。保存前，**取消**会保留密钥。删除被拒绝时，设置保持不变。密钥已删除但设置失败时，警告会说明此删除无法撤销；可重试**保存**完成配置更新，或**关闭**并保留部分提交结果。清除共享凭据会影响使用同一引用的全部功能。没有环境凭据时，清除后供应商将没有认证。环境后备使用**留空使用环境认证**占位文字，输入留空时显示一条检测提示。点**清除 API 密钥**后，在点**保存**之前，空输入框只显示**留空使用环境认证**占位文字。下方不显示提示，因为已保存的密钥此时仍遮住环境凭据的状态。其他非空输入不显示认证状态文字。地址配置变量显示在**基础 URL**下方，不计作凭据。

可编辑的密钥草稿非空时，输入框内显示眼睛按钮。选择**显示密钥**检查当前输入，选择**隐藏密钥**重新遮住输入。修改输入或恢复为只读文字后会重新遮住密钥。原生密码框不提供剪切；可选中草稿后按 Backspace 清空，或显示明文后再剪切。已保存凭据仍保持只写。

## 添加自定义接口

对于中转站、公司网关、自建服务器或已安装目录中不存在的供应商，点击**添加**，再选择**自定义接口**。提供小写 Provider ID、基础 URL、API 协议、凭据和至少一个模型。**API 协议**必须选网关实际使用的那一种，选择框提供四种：OpenAI Chat Completions、OpenAI Responses、Anthropic Messages 和 Gemini API，在当前 profile 的 `cordis.patch.yml` 中分别存为 `openai-completions`、`openai-responses`、`anthropic-messages` 和 `google-generative-ai`。Gemini API 的基础 URL 包含 API 版本，例如 `https://gateway.example/v1beta`。一个供应商只使用一种协议，网关同时提供两种时需要建两个供应商。

![自定义接口表单：显示名称、Provider ID、API 协议、API 地址、API 密钥](providers-custom-form.zh.png)

Provider ID 是永久的，因为请求、已保存会话、模型默认值和凭据引用都会使用它。如需重命名供应商，请添加新供应商并删除旧供应商。显示名称、基础 URL、协议、凭据和模型仍可编辑。

### 探测模型

在**模型**一节中选择**获取可用模型**，即可询问端点它提供哪些模型。请求使用表单当前的 API 地址、协议和密钥，已保存的供应商则用已存储的密钥；响应会打开一个可搜索的选择框，列表中已有的模型默认勾选，搜索后勾选要添加的模型、取消勾选要移除的模型，再点**更新列表**。端点未列出的已配置模型保持不变。保存或创建供应商之前不会存储任何内容。

**从 models.dev 选择**无需询问端点即可添加模型：在公开的 [models.dev](https://models.dev) 列表中搜索并勾选模型，再点**添加**。每个模型会带出名称、上下文窗口、输出上限、输入类型和推理等级。供应商使用其他模型 ID 时，在添加后的模型行中修改。两个列表都没有的模型，用**添加模型**新增空白行手动填写。

探测读取的是常见网关公开的列表格式，但并非每个端点都用这些格式作答，所以它只是便利手段而非保证：探测失败或列表为空时，手动添加模型 ID 即可，效果完全一样。内置供应商一律由已安装目录作答，即使其 API 地址指向网关也是如此，要查看网关实际提供的模型，请通过自定义供应商探测。

## 使用多个密钥或账号

打开侧栏的**供应商**并选择一个供应商。**添加密钥**保存另一个 API 密钥，可以一次粘贴多个，每行一个。提供登录的供应商还有**登录另一个账号**，用来添加第二个订阅。

供应商使用列表中第一个可用的密钥或账号应答。请求因限流、额度用完或密钥被拒绝而失败时，由下一个接替，失败的那个开始休息；它所在的行会显示原因和恢复时间。**使用顺序**也可以改为轮流，让每个新对话从下一个开始。进行中的对话会在五分钟内继续使用上次应答它的账号，以便继续利用提示词缓存。行内开关可以停用它，行菜单可以测试、调整顺序、编辑或移除。

已经开始输出的回复不会换账号重来。没有其他账号可用时，休息中的账号仍会最后尝试。

如果最后一次请求仍被限流，且供应商给出了可重试时间，在错误下勾选**限速解除后自动继续**。默认**仅本次**，也可以为**此模型**或**此供应商**记住选择。每次限流都须由供应商给出可重试时间，不沿用上一次的时间。模型规则匹配该供应商下的完整 ID：`deepseek-flash:free` 的规则不适用于 `deepseek-flash`，dsh 不会自动切到付费模型。

在**设置 → 限流恢复**中关闭**允许限流后继续**，即可隐藏提示并取消所有等待。重新开启后保留原来的规则，不会重启已取消的等待。单独调整时，点供应商或模型右侧的菜单。批量调整时，可以先勾选供应商，再切到**模型**勾选具体模型，最后点**批量设置**。**全选结果**只选择当前列表的匹配项。模型规则优先于供应商规则；选择**跟随供应商**即可移除单个模型的例外。

## 使用代理

供应商页面上的**代理**只对该供应商生效。**默认**跟随[整个应用的代理](network-proxy.zh.md)，**直连**不使用代理，**自定义**接受 HTTP、HTTPS 或 SOCKS5 地址，可以带用户名和密码。单个密钥或账号也可以有自己的代理：在它的行菜单中选择**编辑**。某个账号连不上时，只有使用不同代理的账号会接替。

**测试连接**用页面当前显示的内容发送一个很小的请求，无需先保存，并给出耗时或失败原因。该请求可能与其他请求一样计费。

## 从 models.dev 同步模型

dsh 随版本附带每个内置供应商的模型列表。要使用供应商之后发布的模型，请在该供应商页面的**模型**下选择**从 models.dev 同步**。dsh 会下载公开的 [models.dev](https://models.dev) 列表，把你同步的供应商那一部分保存在本机，并每天刷新。在你选择之前不会同步任何内容。

内置列表中的模型始终以内置列表为准；同步只添加更新的模型（带 **models.dev** 标记），并补全手工填写的模型留空的上下文长度和输入类型。**停止同步**会恢复为内置列表。

## 设置提示词缓存有效期与请求选项

在侧栏打开**供应商**并选择一个供应商。页面底部的操作条用于保存或放弃你的修改。

**提示词缓存**列出供应商文档中的有效期，并标出默认值：Claude 为 5 分钟和 1 小时，GPT-5.6 及更新模型为 30 分钟和 12 小时。**关闭**会为允许关闭的模型关闭缓存。**自定义**按所写内容原样发送你输入的有效期，适用于有自己一套有效期的网关；官方 API 会拒绝未列出的有效期。选项下方的各行显示该供应商每组模型实际得到的有效期，以及写入缓存的价格。自行管理缓存的供应商（例如 Google）没有可选项。

**请求选项**包含适配器的其他设置：默认推理等级与 token 预算、传输方式、超时与请求头、未注明参数的模型默认值、图片限制、重试策略和兼容开关。空字段显示它沿用的默认值，折叠的分组显示你设置了几个字段。

## 选择模型

已配置的供应商会出现在模型选择器中。选择模型也会将其设为新会话的默认值。已发送过请求的会话会保留自身日志中记录的模型。

打开供应商的页面，在**模型**下按住一个折叠的模型行拖动，即可调整该供应商内的模型顺序；展开的模型需先收起才能拖动。调整顺序需要鼠标。保存会保留顺序；取消会放弃修改。模型选择器会按该供应商保存的顺序列出模型。

如果已保存默认值指向已删除的供应商，输入框会显示**选择模型**，并在选择其他模型前阻止输入。

<a id="auxiliary-models"></a>
### 辅助模型

在**设置 → 模型 → 辅助模型**中选择共用的默认模型和推理等级。在配置档的 `cordis.patch.yml` 中，设置 `auxiliary-model` 行的 `config.model` 和 `config.reasoningEffort`。默认的 `automatic` 优先查询账号提供的 DeepSeek Flash，其次是 API 密钥提供的 Flash。设置 `config.candidates` 可以更改依次查询的提供商和模型组合。若所有候选模型都未列在对应提供商的目录中，任务使用主模型。远程目录不可用时，DeepSeek 可以使用缓存或内置列表。适配器返回错误或请求失败时，任务停止。

如需为某项任务单独设置模型或推理等级，打开**插件**，选择已启用的插件，再打开**设置**页签。每项任务都可使用辅助模型、主模型或指定的模型。根据首条消息生成标题时，打开**插件 → 会话标题**。启用**随对话更新的标题**后，可在该插件的设置中修改同一项偏好。

使用 YAML 时，在对应的 `auxiliary-model-<任务名>` 行中设置 `config.model`。选择 `primary` 可跟随当前对话选用的主模型，选择 `auxiliary` 可跟随共享辅助模型。要固定模型，请指定提供商和模型。使用 `config.reasoningEffort` 单独设置推理等级。两种标题策略共用 `auxiliary-model-session-title`。参见[补丁示例](../../../packages/llm/auxiliary-model/README.zh.md#use-this-package)。

任务自身指定的推理等级优先。若所选模型不支持该等级，请求会在发送前失败。未单独指定等级时，会话标题和翻译使用模型支持的最低等级。时间线和自动审查仅在使用辅助模型时继承共用等级。若模型不支持继承的等级，服务会发出警告并使用适配器默认值。

会话标题、时间线报告以及使用**所选模型**的翻译默认使用辅助模型。内容可能会发送到其他提供商并在该处计费，时间线报告还会发送对话历史。自动审查默认使用主模型。更换审查模型后，新模型将决定是否允许工具以完全访问权限运行。

**会话日志上传。** 即使对话使用本地或第三方模型，生成标题的请求也可能发给 DeepSeek。**设置 → 通用设置 → 数据管理 → 在使用官方模型 API 时上传 Session Log** 默认开启。开启时，携带活跃会话 ID 且符合上传条件的 DeepSeek 请求除了任务输入，还可能包含待上传的会话事件和环境信息。这适用于标题、时间线报告和自动审查。模型翻译请求不携带会话 ID。关闭此开关后，额外的日志上传会停止，各项任务仍会向所选提供商发送自身的输入。

## 进阶配置

自动生成的[插件配置目录](../../config-catalog.zh.md)列出每个插件的所有受支持字段与默认值；[`dsh-llm-pi-ai`](../../config-catalog.zh.md#deepseek-aidsh-llm-pi-ai) 就是本页所配置的那个供应商段落。[`dsh-llm-pi-ai`](../../../packages/llm/llm-pi-ai/README.zh.md) 和 [`dsh-llm-deepseek`](../../../packages/llm/llm-deepseek/README.zh.md) 参考文档负责直接 `cordis.patch.yml` 配置、目录解析、推理控制、凭据与适配器错误。

::: tip 其他设置
供应商页面涵盖大多数字段。其余字段（例如 `modelOverrides` 和结构化的 `compat` 值）在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 中设置，也就是该页面写入的同一份文档。可以直接编辑它；浏览器与服务器在同一台机器时，也可以点击设置页顶部的**打开配置文件**打开它。适配器会在下一次请求时重新读取，无需重启任何东西。下面各小节介绍多数网关会用到的字段。

按常规方式通过 `dsh web` 启动 Web UI 时，`<profile>` 就是 `web`，完整路径为 `$DSH_HOME/profiles/web/cordis.patch.yml`。如果使用自定义 profile，请替换为启动时指定的名称。
:::

### 图片输入

在供应商页面展开该模型的**模型选项**。**输入类型**独占容量字段下方的一行。手动录入的模型默认勾选同名内置模型的输入类型，没有同名模型时只勾选**文本**。对于支持图片的模型，勾选**图片**；端点不支持图片时取消勾选，然后保存。至少保留一种输入类型；仅图片模型需先勾选图片，再取消文本。

复选框将 pi-ai 模型的选择保存为 `input`，将直连 DeepSeek 适配器的选择保存为 `inputModalities`。也可以在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 中编辑模型；例如，以下自定义 pi-ai 供应商声明了一个纯文本模型和一个视觉模型：

这些示例展示 profile patch 中的配置字段。Cordis 配置覆盖会替换完整条目配置；编辑已有覆盖项时，请保留其他 provider 和字段。

```yaml
- id: llm-pi-ai
  config:
    providers:
      my-gateway:
        apiKeyEnv: GATEWAY_API_KEY
        api: openai-completions
        baseURL: https://gateway.example/v1
        models:
          - id: legacy-chat
          - id: vision-preview
            input: [text, image]
```

Pi-ai 的 `input` 接受 `text` 和 `image`，且只作用于该模型。显式的非空选择优先。省略或为空的 `input` 继承该供应商已安装目录为模型列出的输入类型。该目录未描述的模型采用路由的 `defaultInput`（默认为 `[text]`），并加上同名内置模型的输入类型。复选框会显示这些继承值，仅打开模型行不会保存覆盖值。

在 DeepSeek 编辑器中添加的模型默认同时勾选文本和图片，并保存这两项。DeepSeek 将省略的 `inputModalities` 视为纯文本，并拒绝空列表。取消图片还会移除该模型的 `imagePixelBudget` 和 `imageTargetBytes`，因为 DeepSeek 拒绝纯文本模型上的图片限制。以后重新启用图片且需要自定义限制时，需再次设置这些限制。

修改复选框后如需恢复继承，可在 `cordis.patch.yml` 中移除模型的 `input` 或 `inputModalities` 字段。**恢复默认**会移除整个模型目录覆盖，包括其他模型编辑，因此仅在需要恢复整个目录时使用。

如果你手动录入的模型全都接受图片，可以在路由上设置一次回退值，不必逐个模型写：

```yaml
- id: llm-pi-ai
  config:
    providers:
      vision-gateway:
        apiKeyEnv: GATEWAY_API_KEY
        api: openai-completions
        baseURL: https://vision.example/v1
        defaultInput: [text, image]
        models:
          - id: first-model
          - id: second-model
```

`defaultInput` 是回退值而不是覆盖值，默认为 `[text]`：在内置供应商上，它只为其目录未描述的模型作答，因此绝不会把目录中本就具备图片能力的模型的该能力去掉。要收窄这类模型，请用它自己的 `input`。内置供应商没有显式 `models` 列表时，写在 `modelOverrides` 下，以模型 id 为键：

```yaml
- id: llm-pi-ai
  config:
    providers:
      anthropic:
        modelOverrides:
          claude-sonnet-4-6:
            input: [text]
```

在 pi-ai 配置中，除模型自身的 `input` 外，每个列表都至少要写一项模态；模型自身的空列表与省略它同义。未知模态在任何位置写入都会被拒绝。

这两个字段都是对你端点的断言，而不是对它的检查。声明了端点并不提供的图片能力的模型不会在这里被拦下，改由供应商拒绝该请求。

### DeepSeek 账号的模型

已登录 DeepSeek 账号的模型列表来自账号服务，因此供应商页不为它提供模型编辑器。要调整单个模型，在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 中使用 `modelOverrides`；字段与 DeepSeek 的 `models` 条目相同，未设置的字段沿用列表中的值：

```yaml
- id: llm-deepseek-account
  config:
    modelOverrides:
      deepseek-flash:
        contextWindow: 524288
        maxTokens: 131072
```

需要更新版 DeepSeek Harness 的模型会以 `CLIENT_UPGRADE_REQUIRED` 失败，并写明需要安装的版本。列表、兜底和门控规则见[账号提供方参考](../../../packages/llm/llm-deepseek-account/README.zh.md)。

### 推理等级

对于声明了推理等级的模型，模型选择器会提供**推理等级**菜单。内置供应商的模型从已安装目录继承其等级，DeepSeek 的模型沿用适配器提供的等级。手动录入的模型会沿用同名内置模型的等级；没有同名模型时，在添加等级之前不声明任何等级，因此模型菜单里不会出现推理等级项，由端点自身的默认值决定模型是否思考。

内置供应商和自定义供应商都可以在其页面设置模型的等级：展开该模型的**模型选项**，然后为**推理等级**选择一种模式。**自动**沿用上文所述的等级，**不推理**声明该模型不推理，**自定义**声明该模型自己的等级，默认带有 low、medium、high 三行；只有模型支持关闭思考时才添加 off 行。每行把一个档位与发送给它的 **API 参数值**配成一对，参数值默认与档位名相同；只有模型供应商的 API 文档写法不同时才需要修改。off 行的 API 参数值可以留空；只有端点需要用某个值来关闭思考（例如 `none`）时才填写。按端点支持的档位增删行，至少保留一个 off 以外的档位，然后保存。使用 Gemini API 协议的自定义供应商只接受 minimal、low、medium、high、xhigh，参数值固定为档位名，且没有 off。为内置供应商的模型声明的等级会取代它继承的等级。重新选择**自动**会删除该声明，内置供应商的模型随即重新继承其等级。

供应商页会把 `reasoningEfforts` 写入 `$DSH_HOME/profiles/<profile>/cordis.patch.yml`，也可以直接在其中声明等级：

```yaml
- id: llm-pi-ai
  config:
    providers:
      my-gateway:
        apiKeyEnv: GATEWAY_API_KEY
        api: openai-completions
        baseURL: https://gateway.example/v1
        reasoning: high
        models:
          - id: my-reasoner
            reasoningEfforts:
              off:
              high: high
              max: max
```

每个键都是菜单提供的一个等级，其值是在协议上以 `reasoning_effort` 发送的写法，因此 `max: xhigh` 可以为自有一套词汇的网关重命名某个等级。只有模型支持关闭思考时才声明 `off`；它是唯一可以留空的等级。路由的 `reasoning` 是会话尚未选择等级时采用的等级。未设置时，声明了 `off` 的模型从 off 开始，其他模型没有起始等级。在选择器中选定某个等级后，它会与模型一起保存为新会话的默认值。

留空的 `off` 发送什么取决于路由的 API 协议：`openai-responses` 发送 `reasoning.effort: "none"`，`anthropic-messages` 发送 `thinking: {type: disabled}`，`openai-completions` 什么都不发送，这只能让「按请求才思考」的模型停下来。在两种 OpenAI 协议上，给 `off` 一个值则改为发送该值。模型拒绝这一指令时，选择 off 或未指定等级的请求都会失败，应从该模型删除 `off`。未声明 `off` 时，未指定等级的请求在 `openai-responses`、`anthropic-messages` 和 `openai-completions` 上不带任何推理参数，等级由端点决定。例外是 `compat.thinkingFormat` 的 `zai`、`qwen`、`qwen-chat-template` 三个取值和 Gemini 协议：无论是否声明 `off`，它们都会发送各自的关闭字段或最低等级。在 `openai-completions` 上，对于「不明确关闭就会思考」的模型——例如 OpenAI 兼容网关后面的 DeepSeek V4——需要 `compat.thinkingFormat: deepseek`：它让 `off` 发送 `thinking: {type: disabled}`，其他每个等级则在 effort 之外再发送 `thinking: {type: enabled}`：

```yaml
        models:
          - id: deepseek-v4-pro
            compat:
              thinkingFormat: deepseek
            reasoningEfforts:
              off:
              high: high
              max: max
```

网关并不提供推理能力的内置供应商模型，可在 `modelOverrides` 下用 `reasoningEfforts: false` 去掉其等级；之后再为它选择等级会被拒绝并报 `UNSUPPORTED_REASONING_EFFORT`。DeepSeek 自身的路由不需要以上任何配置：其模型在选择器中已经提供 `low`、`high` 和 `max`，`llm-deepseek.reasoningEffort` 设置选择器的起始默认值；`off` 只作为该默认值出现在选择器中：

```yaml
- id: llm-deepseek
  config:
    reasoningEffort: max
```

### 请求兼容性

网关可能持有可用的密钥、地址也通得到，却仍然拒绝每一个请求。pi-ai 依据端点的 URL 决定请求的形状——系统提示词由哪个角色承载、输出上限写在哪个字段、思考级别如何传输——而对于它无法识别的地址，会当作 OpenAI 本身来对待。多数 OpenAI 兼容网关至少会拒绝 OpenAI 所接受的某一样东西。

其中两样占了绝大多数。在 `openai-completions` 上，输出上限写作 `max_completion_tokens`，只认 `max_tokens` 的服务端会拒绝。在 Responses 协议上，声明了推理能力的模型，其系统提示词会以 `role: "developer"` 发出，很多网关直接拒绝；`openai-completions` 只对 `api.openai.com` 发送该角色，对其他地址发送 `system`。两者都在供应商页面**请求选项**的**兼容开关**中，以配置键命名。要在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 中设置，请写在路由上：

```yaml
- id: llm-pi-ai
  config:
    providers:
      my-gateway:
        apiKeyEnv: GATEWAY_API_KEY
        api: openai-completions
        baseURL: https://gateway.example/v1
        compat:
          maxTokensField: max_tokens
        models:
          - id: my-model
```

路由的 `compat` 是其模型的默认值，模型自身的则逐字段胜出，因此更正某一个模型无需重述整条路由：

```yaml
        models:
          - id: my-model
          - id: my-reasoner
            compat:
              thinkingFormat: deepseek
```

两者都未设置的字段，沿用已安装 catalog 为该模型记录的值；catalog 也未描述的，落到 pi-ai 的检测。凡是写下的开关都要给值：冒号后留空的键（`supportsDeveloperRole:`）会被拒绝而不是被忽略，因为空值会抹掉 catalog 已知的信息，却又没有给出任何替代。任何协议都不接受的名字同样会被拒绝，报错会列出可用的那些。

每个开关归属于声明了它的那些协议，因此在某个 `api` 上合法的开关，在另一个上可能被拒绝——报错会点名该协议实际提供哪些。与上面的 `input` 一样，开关陈述的是关于你的端点的一个断言，而不是对它的检查：设置一个网关其实并不需要的开关，只是发出一个不同的请求而已。

全部开关、各自接受的取值，以及接受它们的协议，都列在[生成的 `dsh-llm-pi-ai` 配置参考](../../config-catalog.zh.md#deepseek-aidsh-llm-pi-ai)的 `PiAiCompatProfile` 之下——该参考派生自源码，因此不会落后于适配器实际接受的内容。

### 由部署方提供的供应商

部署方可以把供应商条目写入 home patch（`$DSH_HOME/cordis.patch.yml`），从而为这台机器上的每个 profile 提供供应商。每个条目对应一个供应商：`provider` 是它的 ID，与它并列的是该供应商在 profile 自身文件中使用的同一组字段。

```yaml
- insert:
    - id: llm-pi-ai-team-gateway
      name: '@deepseek-ai/dsh-llm-pi-ai/provider'
      config:
        provider: team-gateway
        displayName: Team Gateway
        apiKeyEnv: TEAM_GATEWAY_API_KEY
        api: openai-completions
        baseURL: https://gateway.example/v1
        models:
          - id: team-model
```

供应商页把这类供应商与你自己的供应商并列列出，打开后显示部署方为它配置的设置。它不能在此删除。你可以为它填写自己的 API 密钥；修改其他字段会在保存时被拒绝，因为该供应商保存在部署方的文件中。你自己的供应商仍保存在 profile 的文件中，部署方替换其文件时不受影响。一个供应商 ID 只对应一份配置，因此两个文件使用同一个 ID 时，部署方的条目生效，你的同 ID 供应商不显示，待部署方移除其条目后重新生效。部署方若要提供你自己也可能配置的厂商，应给条目使用独立的 ID 并设置显示名称。只有与内置供应商同名的 ID 才取得该供应商的地址和模型；其他 ID 需要像示例那样声明 `api`、`baseURL` 和 `models`。

## 排错

- **`MISSING_CREDENTIAL`**：在供应商页存储供应商密钥，或提供被引用的环境变量。
- **`UNKNOWN_MODEL`**：选择已配置的模型，或向自定义供应商添加缺失的模型。
- **内置供应商无法提供手动添加的模型**：内置目录没有收录该模型，而该供应商的模型使用不止一种 API 协议，dsh 无法判断新模型使用哪一种。请改用**自定义接口**添加该模型，填写该供应商的 API 地址和该模型端点使用的协议。
- **获取可用模型返回 401**：检查密钥。模型发现按供应商的 API 协议请求对应的列表端点：两种 OpenAI 协议用 Bearer 密钥请求 `GET {baseURL}/models`，Anthropic Messages 用 `x-api-key` 请求 `GET /v1/models`，Gemini API 用 `x-goog-api-key` 请求 `GET {baseURL}/models`。对于不提供列表端点的服务，请手动输入模型。
- **获取可用模型提示既没有 `data` 数组也没有 `models` 对象**：端点返回的列表格式不在探测的读取范围内。请手动输入模型。
- **密钥与地址都正确，网关却拒绝每一个请求**：它的请求形状与 OpenAI 不同。先在 `openai-completions` 路由上设 `compat.maxTokensField: max_tokens`，在 Responses 路由上设 `compat.supportsDeveloperRole: false`。
- **只有推理模型失败**：在 Responses 路由上，pi-ai 把它们的系统提示词以 `developer` 角色发出，而网关拒绝该角色；设 `compat.supportsDeveloperRole: false`。`api.openai.com` 以外的 `openai-completions` 路由发送 `system`；网关要求 `developer` 时设 `compat.supportsDeveloperRole: true`。
- **手动录入的模型没有推理等级菜单**：该模型没有声明任何等级，也没有同名的内置模型。在该模型**模型选项**的**推理等级**中选择**自定义**，或在 `cordis.patch.yml` 中给该模型加上 `reasoningEfforts`。
- **请求因模型拒绝 `none` 或关闭思考而失败**：该模型声明了 `off`，但不支持关闭思考。在**模型选项**中删除它的 Off 行，或从它的 `reasoningEfforts` 中删除 `off`。然后在模型选择器里为该模型重新选择一个推理等级：之前选过的 Off 仍然保存着，替换之前请求会以 `UNSUPPORTED_REASONING_EFFORT` 失败。
- **`off` 无法让 DeepSeek 模型停止思考**：在 `openai-completions` 上，留空的 `off` 不发送任何推理字段，默认思考的端点就继续思考。请在模型或路由上设置 `compat.thinkingFormat: deepseek`。
- **网关后的 Claude 模型在 skill 或插件添加工具后，以 thinking `signature` 无效拒绝请求**：路由在 `tools` 中发送了变化后的工具列表，端点拒绝在此前列表下生成的 thinking 块。网关转发 Anthropic 的 `tool_addition` 块和 `inline-tools-2026-09-15` beta 时，在路由或模型上设置 `compat.supportsMidConvoSystemMessages: true` 和 `compat.supportsMidConvoToolChanges: true`。此后工具列表保持不变，每次变化在后续消息中发送。
- **内置 Anthropic 供应商后面的网关在工具变化后拒绝 `tool_addition` 或 `tool_removal`**：已安装目录声明该模型接受历史中的工具变化，而网关不转发它们。在路由上设置 `compat.supportsMidConvoToolChanges: false`；此后路由在每次请求中发送当前工具列表。
- **自定义路由上的 Gemini 3 或更新模型不按所选推理等级思考**：对于已安装目录未收录的模型，pi-ai 根据模型 ID 识别 Gemini 版本。遇到无法识别的 ID（例如 `gemini-helium`），它会按 Gemini 2.5 的请求形式发送 token 预算，且不带工具调用 ID。在模型上设置 `compat.thinkingConfig: level` 和 `compat.requiresToolCallId: true`。
- **某个 compat 开关因没有值而被拒绝**：冒号后什么都没写。给它一个值，或删掉该键以沿用已安装 catalog 的值。
- **图片在发送前被拒绝**：该模型未声明图片模态。请给自定义供应商的模型加上 `input: [text, image]`；在 DeepSeek 自身的路由上，请从配置的目录中选择支持图片的条目（默认为 `deepseek-flash`），并确认网关提供该模型且支持图片输入。
- **供应商提示图片尺寸超限。** 在 `cordis.patch.yml` 的 pi-ai 供应商配置中，将 `requestImageMaxDimension` 设为端点对宽度和高度都接受的像素上限。省略该设置时，宽高分别采用模型目录中的上限，缺失的上限默认为 2000 像素。
- **供应商提示模型不支持图片。** 检查模型的 `input` 和路由的 `defaultInput`，从启用图片的那一项中移除 `image`，然后开启新会话。原会话的日志里仍有这张图片，继续发送可能再次失败。
