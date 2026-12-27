terraform {
  required_providers {
    google = { source = "hashicorp/google", version = "~> 6.0" }
  }
}
variable "project" { type = string }
variable "region" { type = string }
variable "life_invoker" {
  type = string
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{5,29}@[a-z][a-z0-9-]+\\.iam\\.gserviceaccount\\.com$", var.life_invoker)) && !strcontains(var.life_invoker, "-compute@")
    error_message = "Supply Life's dedicated service account."
  }
}
variable "image" {
  type = string
  validation {
    condition     = can(regex("@sha256:[0-9a-f]{64}$", var.image))
    error_message = "Pin an immutable image digest."
  }
}
provider "google" {
  project = var.project
  region  = var.region
}
# A dedicated identity, created here with no project roles. Never reuse Life's account.
resource "google_service_account" "worker" {
  account_id = "rupert-offline-compute"
}
resource "google_compute_network" "offline" {
  name                            = "rupert-offline"
  auto_create_subnetworks         = false
  delete_default_routes_on_create = true
}
resource "google_compute_subnetwork" "offline" {
  name                     = "rupert-offline"
  network                  = google_compute_network.offline.id
  ip_cidr_range            = "10.91.0.0/23"
  private_ip_google_access = false
}
resource "google_compute_firewall" "deny" {
  name               = "rupert-compute-deny"
  network            = google_compute_network.offline.name
  direction          = "EGRESS"
  priority           = 0
  destination_ranges = ["0.0.0.0/0"]
  deny { protocol = "all" }
}
resource "google_cloud_run_v2_service" "compute" {
  name       = "rupert-offline-compute"
  location   = var.region
  depends_on = [google_compute_firewall.deny]
  lifecycle {
    precondition {
      condition     = var.life_invoker != google_service_account.worker.email
      error_message = "Worker and invoker must be separate identities."
    }
  }
  template {
    execution_environment            = "EXECUTION_ENVIRONMENT_GEN2"
    service_account                  = google_service_account.worker.email
    max_instance_request_concurrency = 1
    timeout                          = "560s"
    vpc_access {
      egress = "ALL_TRAFFIC"
      network_interfaces {
        network    = google_compute_network.offline.name
        subnetwork = google_compute_subnetwork.offline.name
      }
    }
    containers {
      image = var.image
      resources {
        limits = { cpu = "1", memory = "1Gi" }
      }
      volume_mounts {
        name       = "scratch"
        mount_path = "/tmp"
      }
    }
    volumes {
      name = "scratch"
      empty_dir {
        medium     = "MEMORY"
        size_limit = "64Mi"
      }
    }
  }
}
resource "google_cloud_run_v2_service_iam_policy" "only_life" {
  location = var.region
  name     = google_cloud_run_v2_service.compute.name
  policy_data = jsonencode({
    bindings = [{ role = "roles/run.invoker", members = ["serviceAccount:${var.life_invoker}"] }]
  })
}
