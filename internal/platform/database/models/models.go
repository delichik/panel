package models

// AllModels 返回五库全部存量表对应的模型注册清单，
// 父表先于子表排列，保证跨库建表时外键目标已存在。
func AllModels() []any {
	return append(append(append(append(append([]any{}, AppModels()...), LogModels()...), CoordinationModels()...), MetricsModels()...), SecurityModels()...)
}

// AppModels 返回 app 库模型注册清单。
// 顺序满足 FK 依赖：父表（credentials、servers、applications、dns_domains、
// 各 edit_sessions）先于引用它们的子表。
func AppModels() []any {
	return []any{
		&Credential{}, &ImageRegistry{}, &Server{}, &PackageUpdate{}, &PackageRefresh{},
		&ImageUpdate{}, &ImageRefresh{}, &Application{}, &ApplicationPersistentLocation{},
		&ApplicationReconcileState{}, &ContainerObservation{}, &DockerResourceSnapshot{},
		&ApplicationRevisionV3{},
		&DNSDomain{}, &DNSRecordSnapshot{}, &ApplicationEditSession{},
		&ApplicationEditSessionFile{}, &ApplicationEditSessionOperation{},
		&ApplicationFile{}, &ApplicationInstance{}, &FacilityAppConfig{},
		&FacilityStaticAsset{}, &ReverseProxyRoute{}, &FacilityProxyImageState{}, &FacilityEditSession{}, &FacilityEditSessionAsset{},
		&FacilityEditSessionOperation{}, &StorageShareConfig{}, &StorageSharePartition{}, &NetworkProbeConfig{}, &NetworkProbeResult{}, &MetricsFacilityConfig{}, &Certificate{}, &SelfSignedCertificate{},
		&KeyAsset{}, &RuntimeSetting{}, &AppearanceSetting{}, &AuthState{},
		&BackupRecord{},
		&User{}, &Role{}, &RolePermission{}, &UserRole{}, &AccessCredential{}, &Task{}, &TaskStep{},
		&GatewayAuthSigningKey{}, &GatewayAuthToken{}, &GatewayAuthServiceToken{},
	}
}

// LogModels 返回 log 库 3 张表的模型注册清单（进程事件索引、运行事件与密钥导出）。
// application_revisions 已迁入 AppDB；events 已迁入 LogDB，旧 AppDB 中的 events
// 与其他退役表在 Store.Migrate 末尾由已知表裁剪自动清理（不迁移旧事件数据）。
func LogModels() []any {
	return []any{
		&Event{}, &RuntimeEvent{}, &KeyAssetExport{},
	}
}

// CoordinationModels 返回协调库的模型注册清单。旧 lifecycle 表已下线，
// 协调库不再注册任何模型。
func CoordinationModels() []any {
	return []any{}
}

// MetricsModels 返回 metrics 库 1 张表的模型注册清单。
func MetricsModels() []any {
	return []any{&MetricsSnapshot{}}
}

// SecurityModels 返回 security 库的模型注册清单（SSH 会话/失败尝试、入口代理
// 安全事件/封禁名单）。网关认证密钥/令牌索引随运行时配置与热备保存于 app 库。
func SecurityModels() []any {
	return []any{&SSHAccessSession{}, &SSHAccessAttempt{}, &ProxySecurityEvent{}, &ProxyIPBan{}}
}

// ExtraIndexDDLFor 汇总给定模型清单通过 ExtraIndexDDL() 声明的复合/部分/
// 复合 UNIQUE 索引 DDL，按表名分组。语句本身包含 IF NOT EXISTS，供
// Store.Migrate 在步骤之后幂等创建。
func ExtraIndexDDLFor(models []any) map[string][]string {
	out := map[string][]string{}
	for _, m := range models {
		if d, ok := m.(interface{ ExtraIndexDDL() map[string][]string }); ok {
			for table, ddlList := range d.ExtraIndexDDL() {
				out[table] = append(out[table], ddlList...)
			}
		}
	}
	return out
}
