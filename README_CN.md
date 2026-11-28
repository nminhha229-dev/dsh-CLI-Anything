# dsh-cli-anything

鎶?CLI-Anything 鐨?`cli-hub` 娉ㄥ唽琛紝娉ㄥ唽鎴?DeepSeek Harness 鐨勫師鐢熷伐鍏枫€?
[CLI-Anything](https://github.com/HKUDS/CLI-Anything) 鎶婂甫鐣岄潰鐨勮蒋浠惰浆鎴愭湁鐘舵€併€佽兘琚?agent 椹卞姩鐨?CLI锛屽苟閫氳繃 `cli-hub` 鍙戝竷浜嗕竴鐧惧涓幇鎴愮殑 harness銆傝繖涓寘鎶婇偅浠芥敞鍐岃〃鎺ヨ繘 DSH锛氬叚涓甫绫诲瀷鍙傛暟鐨勫伐鍏凤紝澶栧姞涓€涓湡鍘绘湰鏈虹‘璁ゃ€岃繖涓?harness 鍒板簳璺戜笉璺戝緱璧锋潵銆嶇殑妫€鏌ャ€?
## 涓轰粈涔堜笉鏄張涓€涓?skill

涓婃父宸茬粡鏀寔鍏瀹夸富 鈥斺€?Claude Code銆丆ursor銆丆odex銆丱penCode銆丳i銆丠ermes銆丷easonix銆丵oder 鈥斺€?杩欏叓濂楅€傞厤鍏ㄦ槸 skill 褰㈡€侊細妯″瀷璇讳竴浠?`SKILL.md`锛岃嚜宸辨嫾涓€鏉?shell 鍛戒护锛屽啀鑷繁瑙ｆ瀽杈撳嚭銆?
DSH 鏈夎嚜宸辩殑宸ュ叿绯荤粺锛屾墍浠ヨ繖閲屼笉璧伴偅鏉¤矾锛岃€屾槸鎶婃敞鍐岃〃娉ㄥ唽鎴愬伐鍏枫€傛ā鍨嬬敤甯︾被鍨嬬殑鍙傛暟璋?`cli_anything_run`锛岃秴鏃躲€佹埅鏂€佹覆鏌撻兘褰掑涓荤銆傚畠涓嶆槸 fork锛氫笉 vendor 涓婃父浠ｇ爜锛屼篃涓嶆敼涓婃父鏂囦欢锛涢€氳繃杩欓噷瑁呭嚭鏉ョ殑 harness锛屽拰鍒殑瀹夸富瑁呭嚭鏉ョ殑鏄悓涓€涓笢瑗裤€?
浠撳簱閲岀‘瀹炴湁涓€浠?`SKILL.md`锛屼絾瀹冩槸缁?DSH skill 灞傜敤鐨勮矾鐢卞崱 鈥斺€?鍛婅瘔浣犺皟鍝釜宸ュ叿銆佹寜浠€涔堥『搴忋€佷粈涔堟椂鍊欒绂诲紑娉ㄥ唽琛?鈥斺€?涓嶆槸闆嗘垚鏂瑰紡鏈韩銆?
## 瀹夎

`dsh plugin` 鎶婂弬鏁板師鏍疯浆缁?profile 鐩綍閲岀殑 pnpm锛屾墍浠?pnpm 璁ょ殑鍐欐硶閮借兘鐢ㄣ€備粠浠撳簱瑁咃細

```bash
dsh plugin --profile desktop add git+https://github.com/nminhha229-dev/dsh-CLI-Anything.git
```

浠庢湰鍦扮洰褰曡锛?
```bash
dsh plugin --profile desktop add ./path/to/dsh-cli-anything
```

濡傛灉鍖呮斁鍦ㄤ竴涓洿澶т粨搴撶殑瀛愮洰褰曢噷锛屾寚鍚戦偅涓瓙鐩綍鑰屼笉鏄粨搴撴牴 鈥斺€?鍏?clone 涓嬫潵鐢ㄤ笂闈㈤偅鏉℃湰鍦板啓娉曪紝鎴栬€呯敤 pnpm 缁?git 渚濊禆鐨?`#path:` 鍚庣紑銆?
鍔犺繘渚濊禆鍙槸瑁呬簡涓€鍗婏細DSH 杩樺緱**鍔犺浇**瀹冦€俙plugin_manager` 鐨?`install_bundle` 涓や欢浜嬩竴璧峰仛锛堜細鎶婂畠鍐欒繘 profile 鐨?`dsh.profile.bundles`锛夛紱鍗曠嫭璺?`dsh plugin add` 鍙細璁╁寘韬哄湪 `node_modules` 閲岋紝涓嶄細琚浇鍏ャ€?
瑁呮彃浠舵湰韬病鏈夌‖鍓嶇疆锛歚cli_anything_list` / `search` / `info` / `status` 鏄函 Node锛岀洿鎺ヨ娉ㄥ唽琛ㄣ€侾ython 鍙湪浣犵湡瑕佽鎴栬窇 harness 鏃舵墠鐢ㄥ緱涓婏細
- **Python 3.10+ 鍜?pip** 鈥斺€?姣忎釜 cli-hub harness 閮芥槸 Python 鍖呫€?- **git** 鈥斺€?鍙湪娉ㄥ唽琛ㄦ潯鐩殑 `install_cmd` 鏄?`pip install git+...` 鏃堕渶瑕侊紝鑰屼笂娓稿ぇ澶氭暟鏉＄洰閮芥槸杩欑銆傜己 git 鏃?`cli_anything_install` 浼氱洿鎺ュ仠涓嬪苟缁欏嚭淇硶锛屼笉浼氱‖璇曚竴涓涓€鍗婄殑瀹夎銆?
## 鍏釜宸ュ叿

| 宸ュ叿 | 鍙傛暟 | 浣滅敤 |
|---|---|---|
| `cli_anything_list` | `category?`銆乣source?`銆乣limit?`锛?0锛?| 鎸夊垎绫诲垪鍑烘敞鍐岃〃鏉＄洰 |
| `cli_anything_search` | `query`銆乣limit?`锛?0锛?| 鍦ㄥ悕绉般€佹樉绀哄悕銆佹弿杩般€佸垎绫诲洓涓瓧娈甸噷鍋氬拷鐣ュぇ灏忓啓鐨勫瓙涓叉悳绱?|
| `cli_anything_info` | `name` | 鏉＄洰璇︽儏銆佸畨瑁呭懡浠わ紝浠ュ強鏈満渚濊禆鍒ゅ畾 |
| `cli_anything_install` | `name`銆乣dryRun?` | 鎵ц鏉＄洰鐨勫畨瑁呭懡浠わ紝瑁呭畬楠岃瘉鍏ュ彛鐐规槸鍚︾湡鐨勮兘瑙ｆ瀽鍒?|
| `cli_anything_run` | `name`銆乣args?`銆乣timeoutMs?`銆乣maxBytes?` | 璺戝凡瀹夎鐨?harness锛岃繑鍥?stdout銆乻tderr 鍜岄€€鍑虹爜 |
| `cli_anything_status` | `name?` | 鍝簺鏉＄洰鍦ㄦ湰鏈虹湡鐨勮В鏋愬緱鍒板彲鎵ц鏂囦欢銆佷緷璧栨槸鍚﹂綈 |

鍏釜宸ュ叿杩斿洖鍚屼竴涓俊灏侊細`{ ok, message, detail? }`銆俙message` 鏄粰鐢ㄦ埛鐪嬬殑涓€鍙ョ煭璇濓紝`detail` 鏄粨鏋勫寲鏁版嵁銆俙cli_anything_run` 鐨?`message` 閲屾斁鐨勬槸鐪熷疄杈撳嚭 鈥斺€?鐩殑灏辨槸璁╂ā鍨嬩笉鐢ㄧ寽杩欎釜 CLI 鎵撳嚭浜嗕粈涔堛€?
## 鍜?cli-hub 鐨勫樊鍒?
**`info` 鍜?`status` 浼氱湡鍘绘帰娴嬫湰鏈恒€?* 涓婃父 `cli-hub info` 鍙槸鎶?`requires` 鍘熸牱鍥炴樉锛涜繖閲屼細瑙ｆ瀽骞堕€愰」妫€鏌ワ紝缁撹鍙湁浜旂锛?
- `ready` 鈥斺€?闄や簡 harness 鏈韩涓嶉渶瑕佸埆鐨?- `missing-deps` 鈥斺€?`requires` 閲岀殑鍛戒护涓嶅湪 PATH 涓?- `needs-api-key` 鈥斺€?`requires` 鐐瑰悕浜嗕竴涓幆澧冨彉閲忥紙姣斿 `MINIMAX_API_KEY`锛夛紝鑰屽畠娌¤
- `needs-service` 鈥斺€?`requires` 鐐瑰悕浜嗕竴涓湰鍦扮鐐癸紝1.5 绉掑唴 TCP 杩炰笉涓?- `unknown` 鈥斺€?杩欎覆涓滆タ瑙ｆ瀽涓嶄簡锛屽師鏍峰洖鏄撅紝涓嶇寽

瀹佸彲缁欒瘹瀹炵殑 `unknown`锛屼篃涓嶇粰閿欒鐨?`ready`锛涜В鏋愪笉鍑烘潵鏃剁粷涓嶇紪涓€涓緷璧栧嚭鏉ャ€?
**娉ㄥ唽琛ㄦ煡璇笉浼氭姏寮傚父銆?* 瑙ｆ瀽椤哄簭锛氬厛璇讳笂娓歌嚜宸辩殑缂撳瓨 `~/.cli-hub/`锛堥粯璁や竴灏忔椂 TTL锛夛紝鍐嶈蛋涓や釜 GitHub Pages 娉ㄥ唽琛ㄧ鐐癸紙鍚?15 绉掕秴鏃讹級锛岀劧鍚庢槸杩囨湡缂撳瓨锛屾渶鍚庢槸鍖呭唴蹇収銆傚叏閮藉け璐ユ椂杩斿洖绌哄垪琛紝涓嶆姏寮傚父銆?
**鎵ц鏄湁杈圭晫鐨勩€?* 涓嶇粡 shell 鐩存帴 `spawn`锛岄粯璁?120 绉掕秴鏃讹紝鍏?`SIGTERM` 鍐?`SIGKILL`锛泂tdout 鍜?stderr 鍚勮嚜鍙繚鐣欏熬閮?16 KB 骞跺姞鏍囪 鈥斺€?閿欒閫氬父鍦ㄥ熬宸翠笂銆?
## 鏋舵瀯

```text
DSH agent
  鈹? cli_anything_list 路 search 路 info 路 install 路 run 路 status
  鈻?lib/tools.js        鍦?ctx.tools 涓婃敞鍐屽叚涓伐鍏?  鈹?  鈹溾攢鈹€ lib/registry.js   缂撳瓨 鈫?缃戠粶 鈫?杩囨湡缂撳瓨 鈫?鍖呭唴蹇収
  鈹溾攢鈹€ lib/detect.js     PATH / 鐜鍙橀噺 / TCP 鎺㈡祴锛屼緵 info 鍜?status 鐢?  鈹斺攢鈹€ lib/runner.js     spawn(shell:false) 路 瓒呮椂 路 灏鹃儴鎴柇
        鈹?        鈻?  宸插畨瑁呯殑 harness 鍏ュ彛鐐癸紙cli-anything-<name>锛?```

## 寮€鍙?
```bash
node --test test/
```

闇€瑕?Node 20+銆傛祴璇曚笉鑱旂綉銆?
鎻掍欢閰嶇疆椤逛笌榛樿鍊硷細

| 閰嶇疆 | 榛樿鍊?|
|---|---|
| `cliHubPath` | `''`锛堣蛋 PATH 鑷姩鎺㈡祴锛夛紱濉竴涓?`cli-hub` 鍙墽琛屾枃浠跺氨鐩存帴鐢ㄥ畠婊¤冻璇ヤ緷璧?|
| `pythonPath` | `''`锛堣嚜鍔ㄦ帰娴嬶級锛涘～涓€涓В閲婂櫒灏辩敤瀹冿紝璺宠繃 PATH 鎺㈡祴 |
| `registryTtlMs` | `3600000` |
| `defaultTimeoutMs` | `120000` |
| `maxOutputBytes` | `16384` |

## 璁稿彲涓庤嚧璋?
Apache-2.0銆備笂娓?CLI-Anything 涔熸槸 Apache-2.0锛岀増鏉冨綊 HKUDS锛堥娓ぇ瀛︼級銆傝繖涓寘鏄檮鍔犵殑瀹夸富閫傞厤灞?鈥斺€?娌℃湁淇敼鎴?vendor 浠讳綍涓婃父鏂囦欢銆傜‘鍒囪寖鍥磋 [LICENSE](LICENSE) 鍜?[NOTICE](NOTICE)銆?
鎰熻阿 CLI-Anything 鐨勪綔鑰呬滑锛氭敞鍐岃〃銆乭arness 鏍煎紡锛屼互鍙婅繖涓€傞厤灞傛墍渚濊禆鐨勬瀯寤烘柟娉曡锛岄兘鏄粬浠仛鐨勩€?