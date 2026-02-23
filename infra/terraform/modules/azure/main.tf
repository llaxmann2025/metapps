# ─────────────────────────────────────────────────────────────────────────────
# Greenfield Platform — Azure Infrastructure (Terraform)
# Cloud-agnostic: mirrors AWS module functionality using Azure services
# ─────────────────────────────────────────────────────────────────────────────

terraform {
  required_version = ">= 1.5"
  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 3.0"
    }
  }
}

variable "environment"      { type = string }
variable "location"         { type = string  default = "East US" }
variable "db_password"      { type = string  sensitive = true }
variable "jwt_secret"       { type = string  sensitive = true }
variable "llm_api_key"      { type = string  sensitive = true  default = "" }

locals {
  name_prefix  = "greenfield-${var.environment}"
  rg_name      = "${local.name_prefix}-rg"
  common_tags  = {
    project     = "greenfield"
    environment = var.environment
    managed_by  = "terraform"
  }
}

resource "azurerm_resource_group" "main" {
  name     = local.rg_name
  location = var.location
  tags     = local.common_tags
}

# ── Virtual Network ───────────────────────────────────────────────────────────

resource "azurerm_virtual_network" "main" {
  name                = "${local.name_prefix}-vnet"
  location            = azurerm_resource_group.main.location
  resource_group_name = azurerm_resource_group.main.name
  address_space       = ["10.0.0.0/16"]
  tags                = local.common_tags
}

resource "azurerm_subnet" "api" {
  name                 = "api-subnet"
  resource_group_name  = azurerm_resource_group.main.name
  virtual_network_name = azurerm_virtual_network.main.name
  address_prefixes     = ["10.0.1.0/24"]
  service_endpoints    = ["Microsoft.Sql", "Microsoft.KeyVault"]
}

resource "azurerm_subnet" "db" {
  name                 = "db-subnet"
  resource_group_name  = azurerm_resource_group.main.name
  virtual_network_name = azurerm_virtual_network.main.name
  address_prefixes     = ["10.0.2.0/24"]
  delegation {
    name = "postgresql"
    service_delegation {
      name    = "Microsoft.DBforPostgreSQL/flexibleServers"
      actions = ["Microsoft.Network/virtualNetworks/subnets/join/action"]
    }
  }
}

# ── Azure Database for PostgreSQL ─────────────────────────────────────────────

resource "azurerm_postgresql_flexible_server" "main" {
  name                   = "${local.name_prefix}-postgres"
  resource_group_name    = azurerm_resource_group.main.name
  location               = azurerm_resource_group.main.location
  version                = "16"
  administrator_login    = "greenfield"
  administrator_password = var.db_password
  sku_name               = var.environment == "prod" ? "GP_Standard_D4s_v3" : "B_Standard_B2s"
  storage_mb             = var.environment == "prod" ? 131072 : 32768
  backup_retention_days  = 14
  geo_redundant_backup_enabled = var.environment == "prod"
  delegated_subnet_id    = azurerm_subnet.db.id
  tags                   = local.common_tags
}

resource "azurerm_postgresql_flexible_server_database" "greenfield" {
  name      = "greenfield"
  server_id = azurerm_postgresql_flexible_server.main.id
  charset   = "UTF8"
  collation = "en_US.utf8"
}

# ── Azure Cache for Redis ─────────────────────────────────────────────────────

resource "azurerm_redis_cache" "main" {
  name                = "${local.name_prefix}-redis"
  location            = azurerm_resource_group.main.location
  resource_group_name = azurerm_resource_group.main.name
  capacity            = var.environment == "prod" ? 1 : 0
  family              = "C"
  sku_name            = var.environment == "prod" ? "Standard" : "Basic"
  enable_non_ssl_port = false
  minimum_tls_version = "1.2"
  tags                = local.common_tags
}

# ── Key Vault ─────────────────────────────────────────────────────────────────

data "azurerm_client_config" "current" {}

resource "azurerm_key_vault" "main" {
  name                        = "${local.name_prefix}-kv"
  location                    = azurerm_resource_group.main.location
  resource_group_name         = azurerm_resource_group.main.name
  tenant_id                   = data.azurerm_client_config.current.tenant_id
  sku_name                    = "standard"
  soft_delete_retention_days  = 7
  purge_protection_enabled    = var.environment == "prod"
  tags                        = local.common_tags
}

resource "azurerm_key_vault_secret" "jwt_secret" {
  name         = "jwt-secret"
  value        = var.jwt_secret
  key_vault_id = azurerm_key_vault.main.id
}

resource "azurerm_key_vault_secret" "llm_api_key" {
  name         = "llm-api-key"
  value        = var.llm_api_key
  key_vault_id = azurerm_key_vault.main.id
}

# ── Container Registry ────────────────────────────────────────────────────────

resource "azurerm_container_registry" "main" {
  name                = replace("${local.name_prefix}acr", "-", "")
  resource_group_name = azurerm_resource_group.main.name
  location            = azurerm_resource_group.main.location
  sku                 = "Standard"
  admin_enabled       = false
  tags                = local.common_tags
}

# ── Outputs ───────────────────────────────────────────────────────────────────

output "db_host"          { value = azurerm_postgresql_flexible_server.main.fqdn; sensitive = true }
output "redis_host"       { value = azurerm_redis_cache.main.hostname; sensitive = true }
output "redis_ssl_port"   { value = azurerm_redis_cache.main.ssl_port }
output "acr_login_server" { value = azurerm_container_registry.main.login_server }
output "key_vault_uri"    { value = azurerm_key_vault.main.vault_uri }
