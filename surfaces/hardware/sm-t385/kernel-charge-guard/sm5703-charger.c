// SPDX-License-Identifier: GPL-2.0
/* SM5703 charger with conservative Rupert SM-T385 rev05 protection.
 * Derived from the pinned postmarketOS charger overlay. The stock ADC
 * table is a candidate pack sensor, not a calibrated temperature claim.
 * This is software supervision, not an independent hardware thermal cutoff.
 */
#include <linux/extcon.h>
#include <linux/iio/consumer.h>
#include <linux/ktime.h>
#include <linux/mutex.h>
#include <linux/workqueue.h>
#include "rupert-sm-t385-policy.h"
#include <linux/gpio/consumer.h>
#include <linux/i2c.h>
#include <linux/leds.h>
#include <linux/module.h>
#include <linux/of.h>
#include <linux/power_supply.h>
#include <linux/regmap.h>

/*
 * Блок вспышки (FLED). На этой плате свет включается внешним пином
 * FLEDEN (GPIO33), режим EXTERNAL; чисто регистровое включение света
 * не даёт (проверено на живом устройстве). Бит ENABSTMR (таймер,
 * гасящий свет через 1.6 с) не ставим — фонарик должен гореть, пока
 * его не выключат. Ток фонарика: 10 + 10*N мА, N = 1..13 (140 мА
 * максимум — стоковый предел).
 */
#define SM5703_FLEDCNTL1		0x14
#define SM5703_FLEDCNTL1_BASE		0x0c
#define SM5703_FLEDEN_DISABLE		0x00
#define SM5703_FLEDEN_EXTERNAL		0x03
#define SM5703_FLEDCNTL2		0x15
#define SM5703_FLEDCNTL2_INIT		0x94
#define SM5703_FLEDCNTL4		0x17
#define SM5703_IMLED_MAX		13

#define SM5703_STATUS1			0x08
#define SM5703_STATUS3			0x0a
#define SM5703_STATUS3_CHGON		BIT(0)
#define SM5703_STATUS3_TOPOFF		BIT(2)
#define SM5703_STATUS3_DONE		BIT(3)
#define SM5703_CNTL			0x0c
#define SM5703_CNTL_OPMODE_MASK		GENMASK(2, 0)
#define SM5703_CNTL_OPMODE_CHG_ON	0x05
#define SM5703_VBUSCNTL			0x0d
#define SM5703_VBUSCNTL_LIMIT_MASK	GENMASK(5, 0)
#define SM5703_CHGCNTL2			0x0f
#define SM5703_CHGCNTL2_FASTCHG_MASK	GENMASK(5, 0)
#define SM5703_DEVICE_ID		0x1e
#define SM5703_STATUS5			0x6b
#define SM5703_STATUS5_VBUSOK		BIT(5)

/* Ток из поля регистра: 100 мА + N * 50 мА (формула стокового драйвера). */
#define SM5703_FIELD_TO_UA(n)		((100 + (n) * 50) * 1000)

struct sm5703_charger {
	struct regmap *regmap;
	struct power_supply *psy;
	struct led_classdev torch;
	struct gpio_desc *flash_gpio;
 struct gpio_desc *charge_gpio;
 struct iio_channel *thermistor;
 struct extcon_dev *extcon;
 struct notifier_block cable_nb;
 struct delayed_work guard_work;
 struct mutex guard_lock;
 struct rs_policy policy;
 bool stopped;
 int pack_dc, gauge_dc;
 u64 last_sample_ms;

};

static int sm5703_charger_get_property(struct power_supply *psy,
				       enum power_supply_property psp,
				       union power_supply_propval *val)
{
	struct sm5703_charger *chg = power_supply_get_drvdata(psy);
	unsigned int reg;
	int ret;

	switch (psp) {
	case POWER_SUPPLY_PROP_ONLINE:
		ret = regmap_read(chg->regmap, SM5703_STATUS5, &reg);
		if (ret)
			return ret;
		val->intval = !!(reg & SM5703_STATUS5_VBUSOK);
		return 0;

	case POWER_SUPPLY_PROP_STATUS:
		ret = regmap_read(chg->regmap, SM5703_STATUS5, &reg);
		if (ret)
			return ret;
		if (!(reg & SM5703_STATUS5_VBUSOK)) {
			val->intval = POWER_SUPPLY_STATUS_DISCHARGING;
			return 0;
		}
		ret = regmap_read(chg->regmap, SM5703_STATUS3, &reg);
		if (ret)
			return ret;
		if (reg & (SM5703_STATUS3_DONE | SM5703_STATUS3_TOPOFF))
			val->intval = POWER_SUPPLY_STATUS_FULL;
		else if (reg & SM5703_STATUS3_CHGON)
			val->intval = POWER_SUPPLY_STATUS_CHARGING;
		else
			val->intval = POWER_SUPPLY_STATUS_NOT_CHARGING;
		return 0;

	case POWER_SUPPLY_PROP_CURRENT_MAX:
		ret = regmap_read(chg->regmap, SM5703_VBUSCNTL, &reg);
		if (ret)
			return ret;
		val->intval = SM5703_FIELD_TO_UA(reg & SM5703_VBUSCNTL_LIMIT_MASK);
		return 0;

	case POWER_SUPPLY_PROP_CONSTANT_CHARGE_CURRENT:
		ret = regmap_read(chg->regmap, SM5703_CHGCNTL2, &reg);
		if (ret)
			return ret;
		val->intval = SM5703_FIELD_TO_UA(reg & SM5703_CHGCNTL2_FASTCHG_MASK);
		return 0;

	default:
		return -EINVAL;
	}
}

static const enum power_supply_property sm5703_charger_properties[] = {
	POWER_SUPPLY_PROP_ONLINE,
	POWER_SUPPLY_PROP_STATUS,
	POWER_SUPPLY_PROP_CURRENT_MAX,
	POWER_SUPPLY_PROP_CONSTANT_CHARGE_CURRENT,
};

static const struct power_supply_desc sm5703_charger_desc = {
	.name = "sm5703-charger",
	.type = POWER_SUPPLY_TYPE_USB,
	.properties = sm5703_charger_properties,
	.num_properties = ARRAY_SIZE(sm5703_charger_properties),
	.get_property = sm5703_charger_get_property,
};

static const struct regmap_config sm5703_charger_regmap_config = {
	.reg_bits = 8,
	.val_bits = 8,
	.max_register = 0x6b,
};

static int sm5703_torch_set(struct led_classdev *cdev,
			    enum led_brightness brightness)
{
	struct sm5703_charger *chg =
		container_of(cdev, struct sm5703_charger, torch);
	int ret = 0;

	if (brightness) {
		ret = regmap_write(chg->regmap, SM5703_FLEDCNTL4,
				   min_t(int, brightness, SM5703_IMLED_MAX));
		if (!ret)
			ret = regmap_write(chg->regmap, SM5703_FLEDCNTL1,
					   SM5703_FLEDCNTL1_BASE |
					   SM5703_FLEDEN_EXTERNAL);
		if (!ret)
			gpiod_set_value_cansleep(chg->flash_gpio, 1);
	} else {
		gpiod_set_value_cansleep(chg->flash_gpio, 0);
		ret = regmap_write(chg->regmap, SM5703_FLEDCNTL1,
				   SM5703_FLEDCNTL1_BASE |
				   SM5703_FLEDEN_DISABLE);
	}
	return ret;
}

static int sm5703_torch_register(struct i2c_client *client,
				 struct sm5703_charger *chg)
{
	chg->flash_gpio = devm_gpiod_get_optional(&client->dev, "flash-enable",
						  GPIOD_OUT_LOW);
	if (IS_ERR(chg->flash_gpio))
		return PTR_ERR(chg->flash_gpio);
	if (!chg->flash_gpio)
		return 0;

	regmap_write(chg->regmap, SM5703_FLEDCNTL1,
		     SM5703_FLEDCNTL1_BASE | SM5703_FLEDEN_DISABLE);
	regmap_write(chg->regmap, SM5703_FLEDCNTL2, SM5703_FLEDCNTL2_INIT);

	chg->torch.name = "white:torch";
	chg->torch.max_brightness = SM5703_IMLED_MAX;
	chg->torch.brightness_set_blocking = sm5703_torch_set;
	chg->torch.flags = LED_CORE_SUSPENDRESUME;

	return devm_led_classdev_register(&client->dev, &chg->torch);
}

#include "rupert-sm-t385-thermistor.h"

static void rs_disable(struct sm5703_charger *chg)
{
 gpiod_set_value_cansleep(chg->charge_gpio, 0);
 chg->policy.enable = false;
}

static int rs_config_valid(struct sm5703_charger *chg)
{
 static const unsigned int regs[] = {0x0c, 0x10, 0x12};
 static const unsigned int values[] = {0x55, 0x17, 0xfa};
 unsigned int v;
 int i;
 for (i = 0; i < ARRAY_SIZE(regs); i++)
  if (regmap_read(chg->regmap, regs[i], &v) || v != values[i])
   return 0;
 /* Read only. A fast-charge setting at or below the bootloader's is
  * accepted; this driver still never writes charge current. */
 if (regmap_read(chg->regmap, SM5703_CHGCNTL2, &v) || !rs_fastchg_ok(v))
  return 0;
 return 1;
}

static void rs_guard_work(struct work_struct *work)
{
 struct sm5703_charger *chg = container_of(to_delayed_work(work), struct sm5703_charger, guard_work);
 struct power_supply *battery;
 union power_supply_propval temp;
 struct rs_sample s = {0};
 unsigned int status1, status5, limit, code;
 u64 start = ktime_to_ms(ktime_get_boottime());
 int raw, ret;
 bool was_enabled;
 mutex_lock(&chg->guard_lock);
 if (chg->stopped)
  goto out;
 was_enabled = chg->policy.enable;
 s.dcp = extcon_get_state(chg->extcon, EXTCON_CHG_USB_DCP) == 1 &&
         extcon_get_state(chg->extcon, EXTCON_USB) == 0 &&
         extcon_get_state(chg->extcon, EXTCON_USB_HOST) == 0 &&
         extcon_get_state(chg->extcon, EXTCON_CHG_USB_SDP) == 0;
 if (regmap_read(chg->regmap, SM5703_STATUS1, &status1) ||
     regmap_read(chg->regmap, SM5703_STATUS5, &status5))
  goto io_fault;
 s.vbus_ok = !!(status5 & BIT(5));
 s.voltage_fault = !!(status5 & (BIT(6) | BIT(7)));
 s.aicl = !!(status1 & BIT(0));
 s.config_ok = rs_config_valid(chg);
 ret = iio_read_channel_raw(chg->thermistor, &raw);
 if (ret < 0 || rs_temperature(raw, &s.pack_dc))
  goto sensors_done;
 battery = power_supply_get_by_name("sm5703-battery");
 if (!battery)
  goto sensors_done;
 ret = power_supply_get_property(battery, POWER_SUPPLY_PROP_TEMP, &temp);
 power_supply_put(battery);
 if (ret)
  goto sensors_done;
 s.gauge_dc = temp.intval;
 s.sensors_valid = true;
sensors_done:
 s.now_ms = ktime_to_ms(ktime_get_boottime());
 if (chg->last_sample_ms && s.now_ms - chg->last_sample_ms > 1000)
  chg->policy.stable = false;
 chg->last_sample_ms = s.now_ms;
 if (s.now_ms - start > 500)
  s.sensors_valid = false;
 chg->pack_dc = s.sensors_valid ? s.pack_dc : -9999;
 chg->gauge_dc = s.sensors_valid ? s.gauge_dc : -9999;
 rs_step(&chg->policy, &s);
 /* Disable before changing the input budget. Never touch float voltage or
  * charge current. Preserve the register's upper configuration bits. */
 if (regmap_read(chg->regmap, SM5703_VBUSCNTL, &limit))
  goto io_fault;
 code = (chg->policy.ceiling_ma - 100) / 50;
 if (!chg->policy.enable || (limit & 0x3f) != code)
  gpiod_set_value_cansleep(chg->charge_gpio, 0);
 if ((limit & 0x3f) != code &&
     regmap_update_bits(chg->regmap, SM5703_VBUSCNTL, 0x3f, code))
  goto io_fault;
 if (regmap_read(chg->regmap, SM5703_VBUSCNTL, &limit) || (limit & 0x3f) != code)
  goto io_fault;
 gpiod_set_value_cansleep(chg->charge_gpio, chg->policy.enable);
 if (gpiod_get_value_cansleep(chg->charge_gpio) != chg->policy.enable)
  goto io_fault;
 goto again;
io_fault:
 rs_stop(&chg->policy, RS_IO);
 rs_disable(chg);
again:
 if (was_enabled != chg->policy.enable) {
  dev_info(chg->psy->dev.parent, "charge guard %s reason=%u ceiling=%dmA\n",
           chg->policy.enable ? "enabled" : "inhibited", chg->policy.reason, chg->policy.ceiling_ma);
  power_supply_changed(chg->psy);
 }
 schedule_delayed_work(&chg->guard_work, msecs_to_jiffies(250));
out:
 mutex_unlock(&chg->guard_lock);
}

static int rs_cable_notify(struct notifier_block *nb, unsigned long event, void *ptr)
{
 struct sm5703_charger *chg = container_of(nb, struct sm5703_charger, cable_nb);
 mod_delayed_work(system_wq, &chg->guard_work, 0);
 return NOTIFY_OK;
}

static void rs_guard_stop(struct sm5703_charger *chg)
{
 mutex_lock(&chg->guard_lock);
 chg->stopped = true;
 rs_stop(&chg->policy, RS_SUSPEND);
 rs_disable(chg);
 mutex_unlock(&chg->guard_lock);
 cancel_delayed_work_sync(&chg->guard_work);
}

static void rs_guard_cleanup(void *data)
{
 struct sm5703_charger *chg = data;
 extcon_unregister_notifier_all(chg->extcon, &chg->cable_nb);
 rs_guard_stop(chg);
}

static ssize_t protection_show(struct device *dev, struct device_attribute *attr, char *buf)
{
 struct sm5703_charger *chg = i2c_get_clientdata(to_i2c_client(dev));
 int n;
 mutex_lock(&chg->guard_lock);
 n = sysfs_emit(buf, "profile=sm-t385-rev05-v1 reason=%u enabled=%u input_ceiling_ma=%d pack_candidate_decic=%d gauge_decic=%d\n",
  chg->policy.reason, chg->policy.enable, chg->policy.ceiling_ma, chg->pack_dc, chg->gauge_dc);
 mutex_unlock(&chg->guard_lock);
 return n;
}
static DEVICE_ATTR_RO(protection);
static struct attribute *rs_attrs[] = { &dev_attr_protection.attr, NULL };
static const struct attribute_group rs_group = { .attrs = rs_attrs };

static int rs_guard_prepare(struct i2c_client *client, struct sm5703_charger *chg)
{
 struct device_node *root;
 struct of_phandle_args gpio;
 u32 board[2];
 const char *profile;
 int ret;
 root = of_find_node_by_path("/");
 ret = of_property_read_u32_array(root, "qcom,board-id", board, 2);
 of_node_put(root);
 if (ret || board[0] != 8 || board[1] != 5 || !of_machine_is_compatible("samsung,gta2slte"))
  return -ENODEV;
 ret = device_property_read_string(&client->dev, "rupert,charge-profile", &profile);
 if (ret || strcmp(profile, "sm-t385-rev05-v1"))
  return -EINVAL;
 ret = of_parse_phandle_with_args(client->dev.of_node, "charge-enable-gpios", "#gpio-cells", 0, &gpio);
 if (ret)
  return ret;
 ret = gpio.args_count == 2 && gpio.args[0] == 129 && gpio.args[1] == 1 &&
       of_device_is_compatible(gpio.np, "qcom,msm8917-pinctrl") ? 0 : -EINVAL;
 of_node_put(gpio.np);
 if (ret)
  return ret;
 chg->charge_gpio = devm_gpiod_get(&client->dev, "charge-enable", GPIOD_OUT_LOW);
 if (IS_ERR(chg->charge_gpio))
  return PTR_ERR(chg->charge_gpio);
 if (!gpiod_is_active_low(chg->charge_gpio))
  return -EINVAL;
 chg->thermistor = devm_iio_channel_get(&client->dev, "pack-thermistor");
 if (IS_ERR(chg->thermistor))
  return PTR_ERR(chg->thermistor);
 chg->extcon = extcon_get_edev_by_phandle(&client->dev, 0);
 if (IS_ERR(chg->extcon))
  return PTR_ERR(chg->extcon);
 mutex_init(&chg->guard_lock);
 INIT_DELAYED_WORK(&chg->guard_work, rs_guard_work);
 chg->policy.ceiling_ma = 100;
 chg->pack_dc = chg->gauge_dc = -9999;
 return 0;
}

static int rs_suspend(struct device *dev)
{
 struct sm5703_charger *chg = dev_get_drvdata(dev);
 rs_guard_stop(chg);
 if (gpiod_get_value_cansleep(chg->charge_gpio) != 0)
  return -EIO;
 dev_info(dev, "charge guard suspend: enable line inactive\n");
 return 0;
}
static int rs_resume(struct device *dev)
{
 struct sm5703_charger *chg = dev_get_drvdata(dev);
 mutex_lock(&chg->guard_lock);
 chg->stopped = false;
 chg->policy.stable = false;
 mutex_unlock(&chg->guard_lock);
 dev_info(dev, "charge guard resume: fresh qualification required\n");
 mod_delayed_work(system_wq, &chg->guard_work, 0);
 return 0;
}
static DEFINE_SIMPLE_DEV_PM_OPS(rs_pm_ops, rs_suspend, rs_resume);
static void rs_shutdown(struct i2c_client *client)
{
 rs_guard_stop(i2c_get_clientdata(client));
}

static int sm5703_charger_probe(struct i2c_client *client)
{
	struct power_supply_config cfg = {};
	struct sm5703_charger *chg;
	unsigned int id;
	int ret;

	chg = devm_kzalloc(&client->dev, sizeof(*chg), GFP_KERNEL);
	if (!chg)
		return -ENOMEM;

 ret = rs_guard_prepare(client, chg);
 if (ret)
  return dev_err_probe(&client->dev, ret, "charge protection prerequisites missing\n");
 i2c_set_clientdata(client, chg);

	chg->regmap = devm_regmap_init_i2c(client,
					   &sm5703_charger_regmap_config);
	if (IS_ERR(chg->regmap))
		return PTR_ERR(chg->regmap);

	ret = regmap_read(chg->regmap, SM5703_DEVICE_ID, &id);
	if (ret)
		return dev_err_probe(&client->dev, ret, "chip is not responding\n");

	/*
	 * Удерживаем режим зарядки. Обычно он уже включён загрузчиком;
	 * запись страхует от случаев, когда предыдущий владелец шины
	 * оставил микросхему в SUSPEND.
	 */
	ret = regmap_update_bits(chg->regmap, SM5703_CNTL,
				 SM5703_CNTL_OPMODE_MASK,
				 SM5703_CNTL_OPMODE_CHG_ON);
	if (ret)
		return ret;

	ret = sm5703_torch_register(client, chg);
	if (ret)
		return dev_err_probe(&client->dev, ret,
				     "failed to register torch\n");

	cfg.drv_data = chg;
	cfg.fwnode = dev_fwnode(&client->dev);
	chg->psy = devm_power_supply_register(&client->dev,
					      &sm5703_charger_desc, &cfg);
	if (IS_ERR(chg->psy))
		return PTR_ERR(chg->psy);

 chg->cable_nb.notifier_call = rs_cable_notify;
 ret = extcon_register_notifier_all(chg->extcon, &chg->cable_nb);
 if (ret)
  return ret;
 ret = devm_add_action_or_reset(&client->dev, rs_guard_cleanup, chg);
 if (ret)
  return ret;
 ret = devm_device_add_group(&client->dev, &rs_group);
 if (ret)
  return ret;
 schedule_delayed_work(&chg->guard_work, 0);
	dev_info(&client->dev, "SM5703 charger, device id 0x%02x\n", id);
	return 0;
}

static const struct of_device_id sm5703_charger_of_match[] = {
	{ .compatible = "siliconmitus,sm5703mfd" },
	{ }
};
MODULE_DEVICE_TABLE(of, sm5703_charger_of_match);

static struct i2c_driver sm5703_charger_driver = {
	.driver = {
		.name = "sm5703-charger",
		.of_match_table = sm5703_charger_of_match,
  .pm = pm_sleep_ptr(&rs_pm_ops),
	},
	.probe = sm5703_charger_probe,
 .shutdown = rs_shutdown,
};
module_i2c_driver(sm5703_charger_driver);

MODULE_DESCRIPTION("Siliconmitus SM5703 charger driver");
MODULE_LICENSE("GPL");
